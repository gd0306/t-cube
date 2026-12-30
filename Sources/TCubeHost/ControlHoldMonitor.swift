import AppKit
import CubeCore

/// Reads modifier state and event counts, never keyboard text, without capturing or suppressing input.
@MainActor
final class ControlHoldMonitor {
    typealias DeadlineScheduler = (TimeInterval, @escaping @MainActor () -> Void) -> Timer
    struct Snapshot {
        var time: TimeInterval
        var controlHeld: Bool
        var otherModifierHeld: Bool
        var mouseButtonHeld: Bool
        var ordinaryKeyHeld: Bool
        var inputCounts: [UInt32]
        var inputAges: [TimeInterval]
        var modifierCount: UInt32
        var modifierAge: TimeInterval
    }

    private var holdDuration: TimeInterval
    private var gesture: ControlHoldGesture
    var controlReserved: (Bool) -> Bool = { _ in false }
    private var previous: Snapshot?
    private var pendingPress: (time: TimeInterval, modifierCount: UInt32)?
    private let readSnapshot: () -> Snapshot
    private let resources: ControlHoldMonitoringResources
    private let scheduleDeadline: DeadlineScheduler
    private let onSuspend: () -> Void
    private let action: () -> Void
    private static let events: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]
    private static let modifiers: Set<CGKeyCode> = [54, 55, 56, 57, 58, 59, 60, 61, 62, 63]

    init(holdDuration: TimeInterval = ControlHoldGesture.duration,
         readSnapshot: (() -> Snapshot)? = nil,
         notificationCenter: NotificationCenter = NSWorkspace.shared.notificationCenter,
         scheduleDeadline: DeadlineScheduler? = nil,
         onSuspend: @escaping () -> Void = {}, action: @escaping () -> Void) {
        self.holdDuration = holdDuration
        self.gesture = ControlHoldGesture(duration: holdDuration)
        self.readSnapshot = readSnapshot ?? Self.captureSnapshot
        resources = ControlHoldMonitoringResources(center: notificationCenter)
        self.scheduleDeadline = scheduleDeadline ?? Self.makeDeadlineTimer
        self.onSuspend = onSuspend
        self.action = action
    }

    func setHoldDuration(_ duration: TimeInterval) {
        guard duration != holdDuration else { return }
        holdDuration = duration
        resetGesture()
    }

    func start() {
        stop()
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            let suspending = name == NSWorkspace.willSleepNotification || name == NSWorkspace.sessionDidResignActiveNotification
            let token = resources.center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.resetGesture()
                    if suspending { self?.onSuspend() }
                }
            }
            resources.observers.append(token)
        }
        poll()
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.poll() }
        }
        timer.tolerance = 0.01
        resources.timer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func stop() {
        resources.clear()
        resetGesture()
    }

    private func resetGesture() {
        resources.clearDeadline()
        gesture = ControlHoldGesture(duration: holdDuration)
        previous = nil
        pendingPress = nil
    }

    func poll() {
        let sample = readSnapshot()
        // Observe releases too: cube tracking can stop once the pointer leaves its window.
        let reserved = controlReserved(sample.controlHeld)
        var interrupted = sample.otherModifierHeld || reserved
        var pressedAt: TimeInterval?
        var awaitingConfirmation = false
        if sample.controlHeld {
            interrupted = interrupted || sample.mouseButtonHeld || sample.ordinaryKeyHeld
            if let previous {
                if previous.controlHeld {
                    // Counts preserve brief combinations that begin and end between samples.
                    interrupted = interrupted || sample.inputCounts != previous.inputCounts
                    if let pendingPress {
                        interrupted = interrupted || sample.time - previous.time > 0.5 || sample.time < previous.time
                        let transitions = sample.modifierCount &- pendingPress.modifierCount
                        if transitions == 0 {
                            awaitingConfirmation = true
                        } else {
                            interrupted = interrupted || transitions != 1
                            pressedAt = pendingPress.time
                            self.pendingPress = nil
                        }
                    } else {
                        interrupted = interrupted || sample.modifierCount != previous.modifierCount
                    }
                } else {
                    let transitions = sample.modifierCount &- previous.modifierCount
                    if transitions == 0 {
                        // Quartz event statistics can lag behind flagsState after boot.
                        // Wait for exactly one transition; stale statistics cannot cancel
                        // a fresh press or grant permission to open without confirmation.
                        pendingPress = (sample.time, previous.modifierCount)
                        awaitingConfirmation = true
                    } else {
                        interrupted = interrupted || transitions != 1
                        interrupted = interrupted || !sample.modifierAge.isFinite || sample.modifierAge < 0
                        let origin = sample.time - sample.modifierAge
                        // A cached age may predate the last observed release. In that
                        // case use the observed press, never backdate the deadline.
                        pressedAt = origin.isFinite && origin > previous.time && origin <= sample.time ? origin : sample.time
                    }
                    if sample.inputCounts.count != Self.events.count || sample.inputAges.count != Self.events.count {
                        interrupted = true
                    } else {
                        for index in Self.events.indices where sample.inputCounts[index] != previous.inputCounts[index] {
                            let age = sample.inputAges[index]
                            // Equality and unavailable timing cancel rather than admitting a combination.
                            interrupted = interrupted || awaitingConfirmation || !age.isFinite || age <= sample.modifierAge
                        }
                    }
                }
            }
        } else {
            pendingPress = nil
        }
        previous = sample
        if awaitingConfirmation && !interrupted { return }
        if interrupted { pendingPress = nil }
        let fired = gesture.update(controlHeld: sample.controlHeld, interrupted: interrupted, at: sample.time, pressedAt: pressedAt)
        updateDeadline(at: sample.time)
        if fired { action() }
    }

    private func updateDeadline(at time: TimeInterval) {
        guard gesture.deadline != resources.deadlineAt else { return }
        resources.clearDeadline()
        guard let deadline = gesture.deadline else { return }
        let timer = scheduleDeadline(max(0, deadline - time)) { [weak self] in
            guard let self, self.resources.deadlineAt == deadline else { return }
            self.resources.clearDeadline()
            // The deadline is only an extra sample, never permission to bypass input validation.
            self.poll()
        }
        timer.tolerance = 0
        resources.deadlineAt = deadline
        resources.deadlineTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private static func makeDeadlineTimer(after delay: TimeInterval, fire: @escaping @MainActor () -> Void) -> Timer {
        Timer(timeInterval: delay, repeats: false) { _ in MainActor.assumeIsolated { fire() } }
    }

    private static func captureSnapshot() -> Snapshot {
        let source = CGEventSourceStateID.combinedSessionState
        let flags = CGEventSource.flagsState(source)
        let held = flags.contains(.maskControl)
        let counts = events.map { CGEventSource.counterForEventType(source, eventType: $0) }
        let mouseButtonHeld = held && NSEvent.pressedMouseButtons != 0
        let ordinaryKeyHeld = held && (CGKeyCode(0)...127).contains { key in
            !modifiers.contains(key) && CGEventSource.keyState(source, key: key)
        }
        // Read input ages before the modifier age. The ordering makes near-simultaneous
        // events conservative: only a strictly older input is known to precede Control.
        let ages = events.map { CGEventSource.secondsSinceLastEventType(source, eventType: $0) }
        let modifierCount = CGEventSource.counterForEventType(source, eventType: .flagsChanged)
        let modifierAge = CGEventSource.secondsSinceLastEventType(source, eventType: .flagsChanged)
        // Read uptime after the age: subtraction cannot backdate the press by capture overhead.
        return Snapshot(time: ProcessInfo.processInfo.systemUptime, controlHeld: held,
            otherModifierHeld: !flags.intersection([.maskCommand, .maskAlternate, .maskShift, .maskSecondaryFn]).isEmpty,
            mouseButtonHeld: mouseButtonHeld, ordinaryKeyHeld: ordinaryKeyHeld,
            inputCounts: counts, inputAges: ages, modifierCount: modifierCount, modifierAge: modifierAge)
    }
}

/// Owns run-loop and notification registrations even if the monitor is released without stop().
private final class ControlHoldMonitoringResources {
    let center: NotificationCenter
    var timer: Timer?
    var deadlineTimer: Timer?
    var deadlineAt: TimeInterval?
    var observers: [NSObjectProtocol] = []

    init(center: NotificationCenter) { self.center = center }

    func clear() {
        timer?.invalidate(); timer = nil
        clearDeadline()
        for observer in observers { center.removeObserver(observer) }
        observers.removeAll()
    }

    func clearDeadline() {
        deadlineTimer?.invalidate(); deadlineTimer = nil; deadlineAt = nil
    }

    deinit { clear() }
}
