'use strict';

const translations = {"t0":{"zh":"产品","en":"Product"},"t1":{"zh":"桌面","en":"Desktop"},"t2":{"zh":"功能","en":"Features"},"t3":{"zh":"通透玻璃","en":"Glass"},"t4":{"zh":"极光流动","en":"Aurora"},"t5":{"zh":"安静待机","en":"At rest"},"t6":{"zh":"外观与交互","en":"Appearance & interaction"},"t7":{"zh":"玻璃与史莱姆双材质；9 款主题、自定义双色渐变，每 10 或 20 秒自动轮换。","en":"Glass and Slime materials; nine themes, custom two-color gradients and automatic cycling every 10 or 20 seconds."},"t8":{"zh":"悬停显示图标并放大 1.1–4.0 倍；移开后恢复。空闲旋转、滚轮与双指滚动、右键拖动旋转。","en":"Hover reveals icons and enlarges the cube by 1.1–4.0×. Move away to restore; use idle rotation, scrolling, two-finger gestures or right-drag rotation."},"t9":{"zh":"macOS 26+ 支持原生 Clear Liquid Glass，早期系统使用磨砂回退；Windows 使用独立玻璃渲染。","en":"macOS 26+ supports native Clear Liquid Glass, with frosted fallbacks on earlier systems. Windows has its own glass renderer."},"t10":{"zh":"Windows 11 22H2+ 设置与快捷面板使用 Acrylic；旧系统、减少透明度与高对比度使用实色回退。尊重减少动态效果。","en":"Settings and quick panels use Acrylic on Windows 11 22H2+; older systems, reduced transparency and high contrast use solid fallbacks. Reduced motion is respected."},"t11":{"zh":"启动与入口","en":"Launchers & shortcuts"},"t12":{"zh":"六个面各有四个槽位，共 24 个。可放入应用、文件夹、文件、网页、13 项系统设置、内置动作或 AI 快捷指令。","en":"Each of the six faces holds four shortcuts. Fill the 24 slots with apps, folders, files, websites, 13 system settings, built-in actions or AI shortcuts."},"t13":{"zh":"拖入配置、重命名与跨面移动；可点击直达、展开四图标面板，或一键启动整面入口。移除入口不会删除原文件。","en":"Drag and drop, rename or move across faces. Launch directly, expand a four-icon panel, or launch an entire face at once. Removing a shortcut never deletes originals."},"t14":{"zh":"自动获取网页图标，无法获取时保留默认图标；标题前显示单色地球标记，长标题可悬停查看。","en":"Website icons load automatically, with the default icon as a fallback. Titles carry a monochrome globe marker; hover to read long names."},"t15":{"zh":"Windows 提供可搜索的应用选择器，支持已注册系统／Store 应用与便携 .exe。","en":"Windows includes a searchable application picker for registered desktop, system and Store apps, plus portable .exe files."},"t16":{"zh":"桌面与显示器","en":"Desktop & displays"},"t17":{"zh":"靠近屏幕外侧约 32 逻辑像素，离开约 0.8 秒后收成 10 × 56 控制条；悬停恢复，原位置不变。","en":"Within about 32 logical pixels of an outer display edge, leaving for about 0.8 seconds collapses the cube into a 10 × 56 handle. Hover to restore without changing its saved position."},"t18":{"zh":"macOS 约 0.36 秒吸附、0.46 秒展开；可中断，减少动态效果时跳过空间过渡。","en":"macOS uses an approximately 0.36-second absorption and 0.46-second reveal; transitions can be interrupted and are skipped with reduced motion."},"t19":{"zh":"全屏自动隐藏、全局热键召唤（⌥⌘Space / Ctrl+Alt+Space）、四角／中央放置与位置记忆；显示器检测不读取屏幕像素。","en":"Fullscreen auto-hide, global summon hotkey (⌥⌘Space / Ctrl+Alt+Space), corner/center placement and saved positions. Display detection never reads screen pixels."},"t20":{"zh":"双平台独立调节屏幕亮度：macOS 支持原生屏与外接 DDC/CI（含快捷档位），Windows 支持外接显示器 DDC/CI 背光调节。","en":"Independent display brightness: native and external DDC/CI (with quick presets) on macOS, plus external DDC/CI backlight control on Windows."},"t21":{"zh":"双平台显示器输入切换，均支持 2–4 组自定义端口别名、按显示器保存实测代码并回读确认；校准后可直接从 macOS 菜单栏或 Windows 托盘右键菜单切换。硬件兼容性取决于固件、驱动和连接路径。","en":"Display input switching on both platforms with 2–4 custom port aliases, per-display measured codes and confirmed readback; switch directly from the macOS menu bar or Windows tray right-click menu once calibrated. Compatibility depends on hardware and cables."},"t22":{"zh":"剪贴板与常用内容","en":"Clipboard & reusable content"},"t23":{"zh":"会话历史默认仅存内存，启动后自动记录、可暂停、不导入启动前剪贴板，退出即清除；如需跨重启 AI 分类与周报，可在 AI 助手中按需开启 7 天非敏感纯文本归档。","en":"Session history stays in memory by default, starts on launch, can be paused, skips pre-launch items and clears on quit. Optionally enable a 7-day non-sensitive plain-text archive in AI Assistant for cross-restart classification and weekly digests."},"t24":{"zh":"文字最多 100 条：单条 64 KiB、总计 2 MiB；图片最多 10 张：单张 8 MiB PNG、总计 32 MiB、1600 万像素上限。","en":"Up to 100 text entries: 64 KiB each and 2 MiB total. Up to 10 images: 8 MiB PNG each, 32 MiB total and a 16-megapixel limit."},"t25":{"zh":"立方体外长按 Ctrl（默认 1 秒）唤出快捷历史，支持键盘选择、分类筛选、置顶、复制、编辑、图片另存与删除；完整管理支持搜索、多选合并与 AI 分类。","en":"Hold Ctrl outside the cube (1s default) for quick history: keyboard navigation, category filters, pinning, copy, edit, PNG save and delete. Open full history for search, merging and AI classification."},"t26":{"zh":"空白整理、行去重／排序／合并、大小写、JSON、URL、链接提取、Base64 与时间戳转换均在本地预览；复制或明确保存后才写入。图片不含 OCR。","en":"Whitespace cleanup, line dedup/sort/join, case, JSON, URL, URL extraction, Base64 and timestamp tools preview locally. Write only on copy or explicit save; no image OCR."},"t27":{"zh":"常用内容支持分组、收藏、独立库迁移，以及 {{变量}}、默认值与内置日期／剪贴板模板。macOS 用 ⌘⇧Space，Windows 用 Ctrl+Shift+Space 唤出。","en":"Reusable content supports groups, favorites, standalone library transfer, and {{variable}} templates with defaults and built-in date/clipboard values (⌘⇧Space / Ctrl+Shift+Space)."},"t28":{"zh":"粘贴前验证目标焦点；macOS 自动粘贴需要辅助功能授权。无法安全恢复焦点时保留复制内容，供手动粘贴。","en":"Target focus is verified before paste; automatic paste on macOS requires Accessibility permission. When focus cannot be safely restored, content remains copied for manual paste."},"t29":{"zh":"性能、数据与维护","en":"Performance, data & maintenance"},"t30":{"zh":"静置节能暂停渲染：macOS 默认开启，Windows 默认关闭。隐藏时停止渲染；macOS 隐藏／遮挡时延后主题纹理更新。","en":"Idle power saving pauses rendering: enabled by default on macOS, off by default on Windows. Hidden surfaces stop rendering; macOS defers hidden/occluded theme textures."},"t31":{"zh":"复用纹理并限制缓存；修改外观即时保存，仅重置当前外观，不影响入口和位置。","en":"Textures are reused and caches are bounded. Appearance changes save immediately; resetting appearance preserves launchers and position."},"t32":{"zh":"配置导入／导出提供预览、自动滚动备份（保留近 10 份并支持删除）、恢复与失效入口重连；损坏配置保留。显示器映射独立保存。","en":"Configuration import/export includes previews, rolling backups (retains latest 10 with deletion), restore and relinking; corrupt files are preserved. Display mappings stay separate."},"t33":{"zh":"安装版首次启动默认开启登录自启，可关闭并记住；尊重系统批准和禁用状态。","en":"Installed apps enable login startup by default on first launch. Opt out and the choice is remembered; system approvals and disabled states are respected."},"t34":{"zh":"核心功能在本地运行，无需账号。网页图标获取和版本检查需要联网。跨设备同步默认关闭。AI 请求发给所选接口，启用自动分类或自动周报后也会在后台发送。","en":"Core features run locally without an account. Website icons and update checks use the network. Cross-device sync is off by default. AI requests go to your chosen endpoint, including background requests for optional classification or digests."},"t35":{"zh":"悬停 / 移开","en":"Hover / leave"},"t36":{"zh":"显示图标、放大 / 恢复静置","en":"Reveal icons and enlarge / return to rest"},"t37":{"zh":"左键拖动","en":"Left drag"},"t38":{"zh":"移动并保存位置","en":"Move and save position"},"t39":{"zh":"右键拖动 / 滚动","en":"Right drag / scroll"},"t40":{"zh":"自由旋转立方体","en":"Rotate the cube"},"t41":{"zh":"立方体上按住 Ctrl","en":"Hold Ctrl over cube"},"t42":{"zh":"临时恢复原大小，可配合左键拖动","en":"Restore resting size; combine with left drag"},"t43":{"zh":"立方体外 Ctrl 1 秒","en":"Ctrl for 1s outside cube"},"t44":{"zh":"打开剪贴板快捷历史","en":"Open quick clipboard history"},"t45":{"zh":"点击外部 / Esc","en":"Click outside / Esc"},"t46":{"zh":"收起展开的四图标面板","en":"Dismiss the expanded panel"},"t47":{"zh":"需要哪些权限？","en":"Which permissions are needed?"},"t48":{"zh":"核心启动和显示器检测不需要屏幕录制权限。macOS 自动粘贴需要辅助功能授权；语音模式需要麦克风权限（macOS 同时需要系统语音识别权限）；登录自启可能需要系统批准。显示器控制还取决于硬件连接。","en":"Core launching and display detection do not need Screen Recording permission. Automatic paste on macOS requires Accessibility; Voice Mode requires Microphone permission (and Speech Recognition on macOS); login startup may require system approval. Display control also depends on hardware."},"t49":{"zh":"显示器切换一定可用吗？","en":"Will every monitor support switching?"},"t50":{"zh":"不是。显示器需支持 DDC/CI；请用实体菜单分别切到两个输入，在当前活动主机读取代码后保存。检测到设备不代表兼容。切换后失去回读时，请用活动主机或显示器实体菜单恢复。","en":"No. The display must support DDC/CI. Physically select each input, read its code on the active host and save both codes. Detection does not guarantee compatibility. If readback is lost after switching, recover from the active host or physical display menu."},"t51":{"zh":"剪贴板会保存到磁盘吗？","en":"Is clipboard history saved to disk?"},"t52":{"zh":"默认不写磁盘、不开启联网同步，退出即清除。开启跨设备同步后也仅在内存盲中继暂存端到端加密密文最多 30 分钟且不落盘。若在「设置 → AI 助手」主动开启本地 7 天归档，仅会保存非敏感纯文本（最多 7 天 / 500 条）用于跨重启分类与每周汇总，且绝不进入配置备份；图片始终仅存内存。主动保存到常用内容的记录会本地持久化。","en":"By default, session history is never written to disk or sent over the network, and clears on quit. Opting into cross-device sync buffers only E2EE ciphertext in relay RAM for up to 30 minutes with zero disk writes. Enabling the local 7-day archive in Settings → AI Assistant stores only non-sensitive plain text (up to 7 days / 500 items), excluded from backups. Images always stay in memory; saved snippets persist locally."},"t53":{"zh":"下载后如何升级？","en":"How do I upgrade?"},"t54":{"zh":"先正常退出旧版，再安装新版本，原配置与本地偏好会自动保留。官方安装包（T-Cube）与开源基础版（T-Cube Community）目录与更新通道相互独立，请在同一渠道升级。若旧版官方设备后续迁移并锁账至在线账本，联网旧端会收到升级提示；断网时的旧端本地变动不会再合并回在线账本。macOS 当前为 ad-hoc 签名、未做 Developer ID 公证；Windows 安装包未做 Authenticode 签名，系统可能显示安全提示。仅从可信发布渠道下载。","en":"Quit the previous version normally, install the new build and your configuration and local preferences are preserved. Official builds (T-Cube) and open-source T-Cube Community use separate directories and update channels; upgrade within the same channel. Once an older official device is migrated and locked to the upcoming online ledger, online legacy clients receive an upgrade prompt, while offline changes in an un-upgraded legacy client are not merged back into the online ledger. macOS builds are ad-hoc signed and not Developer ID notarized; Windows installers are not Authenticode signed, so system security prompts may appear. Download only from trusted release sources."},"t55":{"zh":"跳到主要内容","en":"Skip to content"},"t56":{"zh":"下载","en":"Download"},"t59":{"zh":"应用、文件、剪贴板、显示器、语音指令与 AI 助手。\n一个悬浮立方体，接起桌面日常。","en":"Apps, files, clipboard, displays, voice commands and AI.\nOne floating cube for your everyday work."},"t60":{"zh":"下载 T-Cube","en":"Download T-Cube"},"t62":{"zh":"macOS / Windows · 免费使用","en":"macOS / Windows · Free to use"},"t69":{"zh":"六个面，\n装下你的快捷入口。","en":"Six faces.\nA place for every shortcut."},"t70":{"zh":"把应用、文件和网页放到常用的位置，也可以为整面配置一组 AI 快捷指令。","en":"Put apps, files and websites within reach, or set up an entire face with AI shortcuts."},"t71":{"zh":"自动获取网页图标，标题清晰可辨。","en":"Automatic website icons, with clearly marked titles."},"t72":{"zh":"左键移动，右键或滚动旋转。","en":"Left-drag to move. Right-drag or scroll to rotate."},"t73":{"zh":"Windows 支持搜索已安装应用。","en":"Search installed apps on Windows."},"t74":{"zh":"材质与主题","en":"Materials and themes"},"t75":{"zh":"玻璃、史莱姆与九款主题，支持自定义渐变和自动轮换。","en":"Glass, Slime and nine themes, with custom gradients and automatic cycling."},"t76":{"zh":"悬停显现，1.1–4.0 倍放大。","en":"Reveal on hover. Enlarge from 1.1–4.0×."},"t81":{"zh":"桌面控制","en":"Desktop controls"},"t83":{"zh":"贴边收起，全屏隐藏","en":"Edge docking and fullscreen hiding"},"t84":{"zh":"移开指针后收起，悬停恢复；全屏时自动隐藏，原位置不变。","en":"Move away to collapse, hover to restore. Hide in fullscreen and keep the saved position."},"t85":{"zh":"播放演示","en":"Play demo"},"t88":{"zh":"macOS 显示器 Type-C 与 HDMI 输入切换","en":"Type-C and HDMI input switching on macOS"},"t89":{"zh":"显示器控制","en":"Display controls"},"t90":{"zh":"从菜单栏或托盘切换显示器输入源并回读确认，双平台均支持独立调节硬件亮度。","en":"Switch display inputs with confirmed readback from the menu bar or tray, and adjust per-display hardware brightness on both platforms."},"t92":{"zh":"硬件要求","en":"Hardware requirements"},"t93":{"zh":"复制过的，\n随时找回来。","en":"Copied once.\nReady when you need it."},"t95":{"zh":"macOS 剪贴板快捷历史面板，包含文字和图片记录","en":"macOS quick clipboard history with text and image records"},"t96":{"zh":"Ctrl 长按一秒","en":"Hold Ctrl for one second"},"t97":{"zh":"在立方体外唤出快捷历史，支持键盘选择、分类筛选、置顶、复制、编辑与删除；完整管理提供搜索、多选合并与 AI 分类。","en":"Open quick history outside the cube with keyboard navigation, category filters, pinning, copy, edit and delete. Full history adds search, merging and AI classification."},"t98":{"zh":"文字处理与 AI 指令","en":"Text & AI tools"},"t99":{"zh":"空白整理、去重排序、JSON、URL、Base64 与时间戳本地预览；配置模型后可一键翻译、提炼、润色或运行自定义指令。","en":"Preview whitespace, dedup/sort, JSON, URL, Base64 and timestamps locally; configure a model to translate, summarize, polish or run custom prompts."},"t100":{"zh":"文案模板与 AI 整理","en":"Snippets & AI grouping"},"t101":{"zh":"分组、收藏、跨平台库迁移、{{变量}} 模板，以及预览确认式 AI 整理分组与智能填表入库。","en":"Groups, favorites, portable library transfer, {{variable}} templates, plus preview-before-apply AI grouping and smart form autofill."},"t106":{"zh":"留在本地，\n轻装运行。","en":"Local by design.\nLight on your desktop."},"t107":{"zh":"空闲节能，隐藏时停止渲染。","en":"Idle power saving. Hidden surfaces stop rendering."},"t109":{"zh":"默认纯内存，归档按需开启","en":"Memory-first, opt-in 7-day archive"},"t110":{"zh":"剪贴板默认仅存内存、退出即清；开启 7 天归档后仅留非敏感纯文本且不进配置备份。图片始终纯内存。","en":"Clipboard stays in memory and clears on quit by default. Opt-in 7-day archive stores only non-sensitive plain text outside backups; images always stay in memory."},"t111":{"zh":"本机存储与配置备份","en":"Local data and backups"},"t112":{"zh":"可导出启动器配置。备份不含 AI 设置、API Key、同步密钥、剪贴板归档和周报。跨设备同步默认关闭。","en":"Export launcher settings without AI settings, API keys, sync keys, clipboard archives or digests. Cross-device sync is off by default."},"t113":{"zh":"完整功能","en":"All features"},"t118":{"zh":"控制与手势","en":"Controls and gestures"},"t119":{"zh":"控制与手势","en":"Controls and gestures"},"t120":{"zh":"把 T-Cube\n放上你的桌面。","en":"Make room\nfor T-Cube."},"t123":{"zh":"Apple Silicon","en":"Apple Silicon"},"t124":{"zh":"下载 macOS 版","en":"Download for macOS"},"t125":{"zh":"macOS 15+ · Apple Silicon · DMG","en":"macOS 15+ · Apple Silicon · DMG"},"t127":{"zh":"独立安装包","en":"Standalone installer"},"t128":{"zh":"下载 Windows 版","en":"Download for Windows"},"t129":{"zh":"Windows 10 22H2 / 11 · x64 · EXE","en":"Windows 10 22H2 / 11 · x64 · EXE"},"t133":{"zh":"SHA-256 校验和","en":"SHA-256 checksums"},"t135":{"zh":"常见问题","en":"Frequently asked questions"},"t137":{"zh":"gd306.cn","en":"gd306.cn"},"heroTitle":{"zh":"常用的一切，\n就在手边。","en":"Your desktop.\nWithin reach."},"launcherAlt":{"zh":"T-Cube 展开的四项网页入口与标题","en":"Four expanded website shortcuts with titles in T-Cube"},"toolsAlt":{"zh":"macOS 剪贴板文字处理窗口，包含 JSON 与 URL 本地工具","en":"Native macOS clipboard text tools with local JSON and URL processing"},"libraryAlt":{"zh":"Windows 常用内容库，包含分组与结构化模板","en":"Native Windows content library with groups and structured templates"},"heroAlt":{"zh":"透明 3D 立方体启动器，图标贴合曲面","en":"Transparent 3D launcher with shortcut icons following the cube’s curved faces"},"announcement":{"zh":"✦ T-Cube v0.31.2 已发布 · macOS 原生 Metal 引擎与低能耗优化","en":"✦ T-Cube v0.31.2 is live · Native Metal Engine & Low-Power Optimization"},"featuresBadge":{"zh":"核心特性","en":"Core Features"},"gesturesBadge":{"zh":"操作交互","en":"Controls & Gestures"},"downloadBadge":{"zh":"获取应用","en":"Get T-Cube"},"faqBadge":{"zh":"解答","en":"FAQ"},"navFeedback":{"zh":"意见反馈","en":"Feedback"},"footerFeedback":{"zh":"意见与建议","en":"Feedback & Ideas"},"aiTitle":{"zh":"复制一段消息，\n提取待办。","en":"Turn a message\ninto a to-do list."},"aiLead":{"zh":"配置模型后，把「提取待办」放到立方体上。复制消息，点一下格位，在旁边的卡片里编辑结果，再复制或粘贴到原处。","en":"Choose a model and pin Extract Actions to the cube. Copy a message, click the slot, then edit the result beside the cube before copying or pasting it back."},"aiMore":{"zh":"协议与隐私边界","en":"Protocols & privacy"},"aiCard1Title":{"zh":"选择本机或远端模型","en":"Local or remote models"},"aiCard1Body":{"zh":"可连接本机 Ollama，也可使用 OpenAI、Claude、Gemini、DeepSeek 等服务。远端服务会收到处理内容和必要的鉴权信息。","en":"Connect to local Ollama or a service such as OpenAI, Claude, Gemini or DeepSeek. Remote services receive the input and required authentication data."},"aiCard2Title":{"zh":"智能分类与可选 7 天归档","en":"Smart categories & opt-in archive"},"aiCard2Body":{"zh":"开启本地归档后，可为新增的本机记录自动分类。按 6 类筛选，或手动调整分类。常用内容分组建议由你确认。","en":"Enable local archiving to auto-classify new clips from this device. Filter by six categories, adjust labels and review suggested snippet groups."},"aiCard3Title":{"zh":"四组 AI 工作面","en":"Four AI work faces"},"aiCard3Body":{"zh":"在设置中选择办公、运维、写作或沟通。确认后会替换当前面的名称和四个入口，套用时不会调用模型。","en":"Choose Office, Operations, Writing or Communication in Settings. Confirm to replace the face name and all four slots. Setup makes no model requests."},"aiCard4Title":{"zh":"每周汇总","en":"Weekly digest"},"aiCard4Body":{"zh":"手动生成前，先核对周期、条数和模型。定时提醒或自动生成至少需要 3 条内容。本机保留近 52 期，支持导出 Markdown。","en":"Check the week, item counts and model before sending. Scheduled reminders and generation need at least three items. Keep up to 52 reports locally and export Markdown."},"aiDetailSummary":{"zh":"AI 助手与每周汇总","en":"AI assistant and weekly digest"},"aiDetail1":{"zh":"提供 9 个供应商预设和自定义配置，支持 OpenAI 兼容、Anthropic 和 Google Gemini 三种协议。远端接口须使用 HTTPS，本机回环地址也可使用 HTTP。","en":"Choose from nine provider presets or a custom endpoint. OpenAI-compatible, Anthropic and Google Gemini protocols are supported. HTTPS is required except on loopback addresses."},"aiDetail2":{"zh":"API Key 保存在本机，鉴权时发送到配置的接口。macOS 使用 0600 权限文件。Windows 优先使用 DPAPI 加密，不可用时改用受限文件。配置备份不含 AI 设置、密钥、归档和周报。","en":"API keys are stored locally and sent to the configured endpoint for authentication. macOS uses a restricted 0600 file. Windows uses DPAPI when available and a restricted file otherwise. Backups exclude AI settings, keys, archives and digests."},"aiDetail3":{"zh":"可选剪贴板本地 7 天纯文本归档（默认关闭，最多 7 天 / 500 条 / 4 MiB），支持固定 6 类 AI 分类筛选、手动调整与低频批量自动分类（5 条或 10 分钟）。自动分类只处理开启后新增、未分类且未被识别为敏感的本机记录。","en":"Optional local 7-day plain-text clipboard archive (off by default, capped at 7 days / 500 items / 4 MiB), with 6 fixed AI categories, manual overrides and low-frequency batch classification (5 items or 10 min). Automatic batches include only new, uncategorized local clips recorded after opt-in that pass the sensitivity check."},"aiDetail4":{"zh":"可将 8 项内置 AI 指令或最多 20 条自定义指令固定到立方体。新增分析日志、故障通报和拟写大纲。从立方体打开前两项或在卡片中重读剪贴板时，可先删去密钥等敏感信息再发送。结果可编辑、复制、粘贴或存入常用内容。","en":"Pin any of eight built-in AI actions or up to 20 custom prompts to the cube. New actions include Analyze Log, Incident Brief and Outline. When you open either of the first two from a slot or reload the clipboard in that card, you can remove secrets before sending. Edit, copy, paste or save the result to your library."},"aiDetail5":{"zh":"每周汇总按自然周聚合非敏感剪贴板与常用内容变更，生成结构化 Markdown 周报（本机保留近 52 周），支持导出 .md、存入常用内容、跨周定时提醒或自动生成，并可绑定为立方体内置动作。手动生成只需 1 条有效内容，确认预览后才发送。","en":"Weekly digests aggregate non-sensitive clipboard entries and snippet changes by calendar week into local Markdown reports (retains 52 weeks), with .md export, save-to-snippets, weekly reminders/auto-generation and a bindable cube action. Manual generation needs just one eligible item and sends only after you confirm the preview."},"aiFaqQ":{"zh":"使用 AI 时，哪些内容会发送给模型服务？","en":"What does the model service receive?"},"aiFaqA":{"zh":"测试连接会向配置的接口发送测试请求和必要的鉴权信息。使用 AI 时，接口还会收到指令及处理所需的文本，例如剪贴板内容或常用片段。开启自动分类或自动周报后，应用会在后台发送相关内容。敏感检测只能识别部分格式，请勿提交机密信息。若希望内容留在本机，请使用在本机运行且不转发请求的模型服务。","en":"Connection tests send a test request and required authentication data to the configured endpoint. AI actions also send instructions and relevant text, such as clipboard entries or snippets. Opting into automatic classification or digests allows background requests. Detection only catches some sensitive formats. Avoid confidential input. To keep processing on your device, use a local service that does not forward requests."},"navSync":{"zh":"跨端同步","en":"Sync"},"syncBadge":{"zh":"跨设备接力","en":"Cross-Device Sync"},"detailsBadge":{"zh":"完整清单","en":"Capabilities"},"expSectionTitle":{"zh":"一个桌面工作台，\n顺手接起全部日常。","en":"One floating workbench\nfor your daily desktop."},"expSectionLead":{"zh":"从六面快捷入口、贴边与显示器控制，到剪贴板、模板库和可选的 AI 助手。","en":"Explore six faces, edge docking, display controls, clipboard history, templates and optional AI tools."},"gesturesLead":{"zh":"鼠标、触控板与快捷键配合默契，不打断当前专注。","en":"Mouse, trackpad and keyboard shortcuts designed to stay out of the way."},"syncTitle":{"zh":"Mac ⌘C，\nWindows 直接 Ctrl+V。","en":"Copy on Mac.\nPaste on Windows."},"syncLead":{"zh":"默认关闭、免注册账号的端到端加密剪贴板接力。内置纯内存盲中继开箱即用，也可一键接入自建服务；纯文本离开本机前完成 AES-256-GCM 加密。","en":"Opt-in, zero-account end-to-end encrypted plain-text clipboard sync. Use the built-in RAM-only blind relay out of the box or point to your own self-hosted server—text is encrypted with AES-256-GCM before leaving your device."},"syncStep1Num":{"zh":"01","en":"01"},"syncStep1Title":{"zh":"生成并复制同步密钥","en":"Generate & copy a sync key"},"syncStep1Body":{"zh":"进入「设置 → 跨设备同步」开启开关，点击「生成新密钥」与「复制密钥」（自动跳过剪贴板历史），然后点击「保存配置」。","en":"Open Settings → Cross-Device Sync, toggle enable, click Generate New Key + Copy Key (skipped from history), then click Save Configuration."},"syncStep2Num":{"zh":"02","en":"02"},"syncStep2Title":{"zh":"在另一台设备粘贴配对","en":"Paste on your other device"},"syncStep2Body":{"zh":"在第二台 Mac 或 Windows 粘贴同一 16–128 位密钥并保存；两端本地通过 HKDF-SHA256 派生房间标识与永不上传的加密密钥。","en":"Paste the same 16–128 char key on your second Mac or Windows PC and save. Both devices derive room IDs and never-uploaded encryption keys locally via HKDF-SHA256."},"syncStep3Num":{"zh":"03","en":"03"},"syncStep3Title":{"zh":"即刻加密接力，标记来源","en":"Encrypted relay with device badges"},"syncStep3Body":{"zh":"纯文本（≤ 64 KiB）经 AES-256-GCM 加密穿过纯内存盲中继，通过 HTTPS 长轮询实时送达对端剪贴板与历史列表，并附 [设备名] 徽章。","en":"Plain text (≤ 64 KiB) encrypts with AES-256-GCM across the RAM-only relay, arriving over HTTPS long-poll ready to paste with a [Device] history badge."},"syncDemoTitle":{"zh":"交互式端到端同步演示","en":"Interactive E2EE Sync Preview"},"syncDemoDesc":{"zh":"点击示例剪贴板并触发双向模拟接力，直观查看盲密文载荷、来源设备徽章、仅历史模式与敏感凭证本地拦截保护。","en":"Pick a sample clipboard item and trigger a simulated transfer to inspect the blind ciphertext payload, device badges, history-only mode and local secret guard."},"syncSampleGroupLabel":{"zh":"选择示例剪贴板文本","en":"Choose sample clipboard text"},"syncSampleSql":{"zh":"SQL 查询","en":"SQL Query"},"syncSampleCmd":{"zh":"终端指令","en":"Shell Command"},"syncSampleUrl":{"zh":"网页链接","en":"URL"},"syncSampleSecret":{"zh":"疑似敏感密钥","en":"API Key Guard"},"syncAutoApplyLabel":{"zh":"自动写入对端剪贴板（可直接 Ctrl+V / ⌘V）","en":"Auto-apply to target clipboard (paste right away)"},"syncTriggerMacToWin":{"zh":"模拟 Mac ⌘C → Windows","en":"Simulate Mac ⌘C → Windows"},"syncTriggerWinToMac":{"zh":"模拟 Windows Ctrl+C → Mac","en":"Simulate Windows Ctrl+C → Mac"},"syncManualConfirm":{"zh":"确认手动「发送到同步设备」","en":"Confirm manual \"Send to Sync\""},"syncRelayTitle":{"zh":"盲中继 · Blind Relay","en":"Blind Relay"},"syncRelayBadges":{"zh":"仅内存 · 30m TTL · 零落盘 · 零正文日志","en":"RAM-only · 30m TTL · Zero disk · Zero content logs"},"syncSelfHostNote":{"zh":"默认内置官方盲中继（https://tcube.gd306.cn/api/clipboard-sync）；也可在「设置 → 跨设备同步 → 高级设置」填入自建单文件 Python 中继地址。","en":"Uses the built-in official blind relay (https://tcube.gd306.cn/api/clipboard-sync) by default, or point Advanced Settings to your own self-hosted single-file Python relay."},"syncDetailSummary":{"zh":"跨设备加密剪贴板同步","en":"Cross-device encrypted clipboard sync"},"syncDetail1":{"zh":"默认关闭、免注册账号，支持 macOS 与 Windows 双向实时同步纯文本（UTF-8 ≤ 64 KiB）；在「设置 → 跨设备同步」一键生成 16–128 位同步密钥并在另一台设备粘贴保存即可配对。","en":"Opt-in (off by default) with zero accounts, syncing plain text (UTF-8 ≤ 64 KiB) between macOS and Windows. Generate a 16–128 char sync key on one computer, paste it on the other, and save to pair."},"syncDetail2":{"zh":"客户端本地使用 HKDF-SHA256 派生域隔离的房间路由、鉴权令牌与 AES-256-GCM 内容密钥（encKey 永不离开本机）；每条消息附随机 12 字节 Nonce 与房间绑定 AAD，防跨房间重放。","en":"Clients derive domain-separated room routing, auth tokens and AES-256-GCM encryption keys locally with HKDF-SHA256 (encKey never leaves the device), using a fresh 12-byte nonce and room-bound AAD per item."},"syncDetail3":{"zh":"官方默认盲中继（https://tcube.gd306.cn/api/clipboard-sync）基于零第三方依赖 Python asyncio，仅在内存暂存密文（每房最多 20 条、30 分钟 TTL、全局 32 MiB / 4,000 房上限），不落盘且不记录正文或密钥日志；高级设置支持接入自建中继。","en":"The built-in blind relay runs zero-dependency Python asyncio in RAM only (20 items/room, 30-min TTL, 32 MiB / 4,000-room global cap) with zero disk writes or payload/token logs; Advanced Settings supports custom self-hosted relays."},"syncDetail4":{"zh":"接收模式可选默认「自动写入本机剪贴板（可直接粘贴）」或关闭改为仅写入历史列表；同时内置自写抑制 + deviceId/messageId 去重防回环、疑似密钥自动跳过（可单条手动确认发送），以及暂停剪贴板记录同步暂停自动外发。","en":"Receive items directly into the system clipboard (instant Ctrl+V / Cmd+V) or toggle history-only mode with [Device] badges. Includes own-write loop suppression, deviceId/messageId deduplication, sensitive-text auto-skip (with manual per-entry confirm), and pause coupling."},"syncDetail5":{"zh":"同步配置（clipboard-sync-settings.json）与本机密钥（clipboard-sync-secret.json：macOS 0600 权限文件 / Windows DPAPI 加密）均独立存储且绝不随配置备份导出。","en":"Sync settings (clipboard-sync-settings.json) and write-only local keys (clipboard-sync-secret.json: 0600 on macOS, DPAPI on Windows) are isolated locally and excluded from configuration backups."},"syncFaqQ":{"zh":"跨设备剪贴板同步安全吗？中继服务器能看到我复制的内容吗？","en":"Is cross-device clipboard sync private? Can the relay read my clipboard?"},"syncFaqA":{"zh":"同步功能默认关闭。开启后，只有纯文本和设备名会在客户端本地使用由同步密钥派生的 AES-256-GCM 密钥加密，加密密钥绝不上传。官方盲中继仅在内存中暂存无法解密的密文（最多 30 分钟自动销毁，不写磁盘也不记内容日志），而且默认自动跳过疑似 API Key、Token、JWT 与私钥。同步密钥保存在本机受保护存储中且绝不进配置备份；你也可以随时填入自己部署的中继地址。","en":"Sync is off by default. When enabled, text and device names are encrypted locally with AES-256-GCM using a key derived from your sync key—the encryption key never leaves your computer. The blind relay holds only unreadable ciphertext in RAM (30-minute TTL, zero disk writes, zero payload logs), suspected keys/JWTs/private keys are skipped automatically, local sync keys are excluded from backups, and you can self-host the relay anytime."},"aiSample":{"zh":"示例消息","en":"Sample message"},"aiMessage":{"zh":"“周四下班前把发布说明发给小林，周五上午再确认回滚方案。”","en":"“Send Lin the release notes by Thursday evening and confirm the rollback plan on Friday morning.”"},"aiExtract":{"zh":"试用结果卡","en":"Try the result card"},"aiFirst":{"zh":"周四下班前 · 将发布说明发给小林","en":"By Thursday evening · Send Lin the release notes"},"aiSecond":{"zh":"周五上午 · 确认回滚方案","en":"Friday morning · Confirm the rollback plan"},"aiDemoNote":{"zh":"固定示例，不读取剪贴板，不调用模型。","en":"Sample only. No clipboard reads or model calls."},"aiTasks":{"zh":"提取待办","en":"Extract tasks"},"aiSummary":{"zh":"提炼要点","en":"Summarize"},"aiSummaryResult":{"zh":"本周发布准备：周四前发出发布说明，周五确认回滚方案。","en":"Release prep this week: send the notes by Thursday evening and confirm rollback on Friday morning."},"aiEdit":{"zh":"编辑示例结果","en":"Edit the sample result"},"aiCopy":{"zh":"复制结果","en":"Copy result"},"aiReset":{"zh":"重置","en":"Reset"},"aiCopied":{"zh":"已复制","en":"Copied"},"aiCopyFailed":{"zh":"请选中文字手动复制。","en":"Select the text and copy it manually."},"collectionDraws":{"zh":"当前已发布的官方版 v0.31.2 提供 R 到 SP 五档收藏主题图鉴与首次 3 次星穹祈愿（本机结算，不含 Windows 桌面玩偶），可随时佩戴已拥有主题或切回经典外观；v2 联网抽卡与 Windows 桌面玩偶属于开发中官方新版本能力。公开仓库源码构建的是独立的 T-Cube Community 开源基础版（使用 T-Cube-Community 目录，不含私有扩展，默认关闭官方更新）。","en":"The published Official v0.31.2 release includes five collectible theme tiers (R to SP) with three starter draws settled locally (without Windows desktop mascots); equip owned themes or return to the classic look anytime. Server-verified v2 online draws and Windows desktop mascots are in development for a future Official release. Building from the public repository produces standalone T-Cube Community (separate T-Cube-Community directory, no private extensions, official updates disabled)."},"collectionSync":{"zh":"已发布的官方版 v0.31.2 在同步收藏权益时仅发送派生设备标识码、应用版本与已应用的下发记录 ID，抽卡历史与剩余次数保存在本机；开发中官方新版本将迁至本机 Ed25519 设备凭据在线校验。开源基础版（T-Cube Community）不发起任何权益或玩偶请求。","en":"Published Official v0.31.2 sends only a derived device code, app version, and applied grant IDs when syncing rewards; draw history and remaining chances stay local. Upcoming Official builds will migrate to per-device Ed25519 online verification. Open-source T-Cube Community makes zero entitlement or mascot requests."},"editionFaqQ":{"zh":"官网下载的「官方版」与 GitHub 源码构建的「开源基础版」有什么区别？","en":"What is the difference between Official builds and open-source T-Cube Community?"},"editionFaqA":{"zh":"官网当前提供的是已发布的官方版 v0.31.2 安装包，使用 T-Cube 数据目录，包含全部核心桌面启动器、剪贴板、语音、AI 功能、官方更新通道与本机结算的收藏主题图鉴（同步权益时发送派生设备码、应用版本与已应用下发 ID；v0.31.2 暂不含 Windows 桌面玩偶，v2 联网抽卡与玩偶属于开发中官方新版本）。从 GitHub 公开仓库编译得到的是独立的 T-Cube Community 开源基础版，使用独立的 T-Cube-Community 数据目录，不含私有扩展、不连接权益服务且关闭官方更新，两者可并存不冲突。","en":"This site currently distributes the published Official v0.31.2 installers using the T-Cube data directory, with all core launcher, clipboard, voice, and AI features, official updates, and locally settled collectible themes (reward sync sends a derived device code, app version, and applied grant IDs; v0.31.2 does not include Windows desktop mascots, which along with v2 online draws are part of the upcoming Official line). Compiling the public GitHub repository builds standalone T-Cube Community with its own T-Cube-Community data folder, no private extensions, zero entitlement requests, and official updates disabled, so both editions coexist cleanly."},"navVoice":{"zh":"语音模式","en":"Voice"},"voiceBadge":{"zh":"语音模式 · 新增","en":"Voice Mode · New"},"voiceTitle":{"zh":"长按立方体，\n开口直达一切。","en":"Hold the cube.\nSpeak to act."},"voiceLead":{"zh":"不用翻面找入口。在立方体上原地长按左键约 0.4 秒唤起语音浮层，松手自由说话，按 Enter 立即执行；内置本地秒速直达、剪贴板实时意图预测与自由口述 AI 处理。","en":"Skip hunting across cube faces. Hold left-click on the cube for 0.4s to open the voice HUD, release to speak hands-free, and press Enter to run—combining instant local routing, clipboard intent prediction and freeform AI."},"voiceStep1Num":{"zh":"01","en":"01"},"voiceStep1Title":{"zh":"长按唤起，松手自由说话","en":"Hold 0.4s, release & speak"},"voiceStep1Body":{"zh":"原地长按立方体左键约 0.42 秒唤起紧凑语音浮层，松手即可自然说话；收音期间自动接管 Enter 立即执行、Esc 随时取消，也可在设置里按需开启「说完停顿自动执行」。","en":"Hold primary click on the cube for ~0.42s to raise the voice HUD, then release and talk naturally. Enter commits immediately and Esc cancels from anywhere; optional pause-to-submit lives in Settings."},"voiceStep2Num":{"zh":"02","en":"02"},"voiceStep2Title":{"zh":"剪贴板内容本地实时预测","en":"Local clipboard intent hints"},"voiceStep2Body":{"zh":"复制报错日志、英文段落、待办沟通或结构化信息后再长按立方体，浮层纯本地零延迟预测 3 个最可能的操作胶囊——照着说出来，或直接点一下立即执行。","en":"Copy a stack trace, English paragraph, task message or structured snippet before holding the cube. The HUD predicts 3 likely actions locally with zero latency—speak one or click a pill directly."},"voiceStep3Num":{"zh":"03","en":"03"},"voiceStep3Title":{"zh":"双层路由与自由口述处理","en":"Two-tier routing & freeform AI"},"voiceStep3Body":{"zh":"固定口令（展开运维面、打开剪贴板/周报、运行中英互译等）走本地快速匹配免调模型；自由口述处理剪贴板（如“改成礼貌的英文邮件”）走 AI 浮层卡片并保留敏感凭证确认。","en":"Direct commands (expand a face, open clipboard/digest, run built-in actions) match locally without calling a model. Freeform clipboard instructions route to the AI card while keeping secret confirmation intact."},"voiceDemoTitle":{"zh":"交互式语音模式体验","en":"Interactive Voice Mode Preview"},"voiceDemoDesc":{"zh":"切换不同剪贴板场景，点击预测胶囊或「模拟语音执行」，直观查看本地预测、双层路由与执行结果。（纯页面演示，不申请麦克风）","en":"Switch clipboard scenarios and click predicted pills or Simulate Voice Run to preview local hints, routing and execution. (Page simulation only; no microphone access.)"},"voiceSceneGroupLabel":{"zh":"选择语音场景示例","en":"Choose a voice scenario"},"voiceSceneLog":{"zh":"报错日志","en":"Error Log"},"voiceSceneEn":{"zh":"英文段落","en":"English Text"},"voiceSceneFreeform":{"zh":"自由口述处理","en":"Freeform AI"},"voiceSceneDirect":{"zh":"免翻面直达","en":"Instant Jump"},"voiceSimulateBtn":{"zh":"模拟长按并回车执行","en":"Simulate Hold + Enter"},"voiceEngineNote":{"zh":"macOS 使用系统原生 Apple Speech（支持设备端识别）；Windows 内置 sherpa-onnx 中英双语离线流式模型，首次使用按需从官方高速镜像下载（约 190 MB，附 SHA-256 校验），音频绝不上传。","en":"macOS uses native Apple Speech (on-device supported); Windows runs an on-device sherpa-onnx bilingual streaming model downloaded on demand from the official high-speed mirror (~190 MB with SHA-256 checks). Audio never leaves your machine."},"voiceMore":{"zh":"查看语音规格与离线模型说明","en":"Voice specs & offline model details"},"gestureVoiceTitle":{"zh":"立方体上左键长按 0.4 秒","en":"Hold left-click on cube (0.4s)"},"gestureVoiceBody":{"zh":"唤起语音模式与剪贴板意图预测，松手说话、Enter 执行、Esc 取消","en":"Open Voice Mode & clipboard predictions; release to speak, Enter to run, Esc to cancel"},"gestureSummonTitle":{"zh":"⌥⌘Space / Ctrl+Alt+Space","en":"⌥⌘Space / Ctrl+Alt+Space"},"gestureSummonBody":{"zh":"全局召唤或隐藏立方体（可选在光标附近出现）","en":"Globally summon or hide the cube (optionally near the cursor)"},"gestureLibraryTitle":{"zh":"⌘⇧Space / Ctrl+Shift+Space","en":"⌘⇧Space / Ctrl+Shift+Space"},"gestureLibraryBody":{"zh":"随时唤出常用内容库与 {{变量}} 文案模板","en":"Open reusable snippets and {{variable}} templates from anywhere"},"voiceDetailSummary":{"zh":"语音模式与版本新功能向导","en":"Voice Mode & What's New guide"},"voiceDetail1":{"zh":"原地长按立方体左键约 0.42 秒唤起紧凑磨砂／亚克力语音浮层（不影响轻点启动与拖动移动）；松开左键即可自由说话，收音期间全局接管 Enter 立即执行、Esc 随时取消，默认关闭停顿自动提交，可在「设置 → AI 助手」按需开启。","en":"Hold left-click on the cube for ~0.42s to raise a compact frosted/Acrylic voice HUD without interfering with click or drag. Release to speak freely—Enter commits and Esc cancels globally while listening; pause-to-submit is off by default and toggleable in Settings → AI Assistant."},"voiceDetail2":{"zh":"纯本地剪贴板意图预测：唤起语音浮层时自动检测当前剪贴板文本特征（报错堆栈、英文长段、待办消息、结构化信息、会议要点等），零延迟生成 3 个可点击也可口述的建议胶囊；疑似敏感文本只显示脱敏提示，不把原文发往云端。","en":"On-device clipboard intent prediction: opening Voice Mode inspects clipboard patterns locally (stack traces, English prose, action items, structured snippets) to render 3 clickable or speakable suggestion pills with zero latency; suspected secrets show masked hints only."},"voiceDetail3":{"zh":"双层命令路由：本地快速匹配毫秒级直达指定面（如“打开运维面”）、内置功能（剪贴板历史、常用内容、每周汇总、设置、隐藏立方体）、已配置入口及 8 项内置 AI 指令；复杂口语或自由口述处理当前剪贴板（如“把这段改成礼貌的英文邮件”）走已配置 AI 模型，打开立方体 AI 卡片并沿用敏感凭证二次确认。","en":"Two-tier command routing: fast local matching immediately executes face expansion, built-in tools (clipboard history, snippets, weekly digest, settings, hide cube), pinned slots and all 8 built-in AI actions. Complex phrasing or freeform clipboard requests route through your configured AI model into the Cube AI card with sensitive-text confirmation."},"voiceDetail4":{"zh":"双端离线语音转文字：macOS 使用原生 Apple Speech 框架（支持设备端识别）；Windows 集成 sherpa-onnx 离线流式 Zipformer int8 中英双语模型，首次使用按需从官方高速镜像下载（约 190 MB，带 SHA-256 校验，支持本地目录导入与一键删除），安装包体积保持轻量。","en":"Local speech-to-text on both platforms: macOS uses native Apple Speech (on-device supported); Windows integrates an offline streaming Zipformer int8 bilingual model via sherpa-onnx, downloaded on demand from the official high-speed mirror (~190 MB with SHA-256 verification, local folder import and one-click removal) to keep the installer lean."},"voiceDetail5":{"zh":"版本新功能向导：安装或升级到包含重磅新功能的版本后，首次启动居中展示分步亮点卡片（支持上一步／下一步／跳过与键盘翻页），看完即不再重复弹出，纯修 Bug 补丁版不打扰；随时可在「设置 → 启动与更新 → 查看本版新功能」重新打开。","en":"What's New onboarding guide: installing or upgrading to a feature release displays a centered step-by-step highlight card once on first launch (with Next/Back/Skip and keyboard navigation). Bugfix patches stay silent, and you can replay the guide anytime under Settings → Startup & Updates."},"voiceFaqQ":{"zh":"语音模式会上传我的录音吗？Windows 离线模型为什么要按需下载？","en":"Does Voice Mode upload my audio? Why does Windows download the voice model on demand?"},"voiceFaqA":{"zh":"Windows 端语音转文字 100% 由本机 sherpa-onnx 离线模型完成，原始音频绝不离开设备；macOS 使用系统原生 Speech 框架并优先设备端识别。固定口令与剪贴板意图预测均在本地完成；只有当你口述自由 AI 需求或需要大模型理解复杂口令时，才会把转写后的文字（及待处理的剪贴板文本）发送到你在 AI 助手中自选的模型接口，并保留敏感凭证二次确认。Windows 离线中英流式模型约 190 MB，按需从官方高速镜像下载并做 SHA-256 校验，可避免让不需要语音的用户承担额外安装包体积，也可随时在设置中导入或删除。","en":"On Windows, speech-to-text runs 100% locally via sherpa-onnx—raw audio never leaves your PC. macOS uses Apple Speech with on-device recognition preferred. Direct commands and clipboard predictions run locally; only freeform AI instructions or complex routing send transcribed text (and clipboard text when requested) to your chosen AI endpoint, with sensitive-text confirmation preserved. Downloading the ~190 MB Windows bilingual streaming model on demand from the official high-speed mirror (with SHA-256 verification) keeps the base installer lightweight, and you can import or delete the model anytime in Settings."}};

const themeLabels = {
    zh: { group: "外观主题", system: "跟随系统", light: "浅色模式", dark: "深色模式" },
    en: { group: "Theme mode", system: "System", light: "Light", dark: "Dark" }
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

let language = "zh";
let themeMode = "system";
let resolvedTheme = "dark";
let selectedMaterial = 0;
let releaseState = "initial";
let latestVersion = "0.31.2";
let triggerFieldPulse = null;
let renderSyncDemo = null;
let renderVoiceDemo = null;

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (!prefersReducedMotion) {
    document.documentElement.classList.add("js-motion");
}

const colorSchemeMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function updateThemeIndicator() {
    const activeBtn = $('[data-theme-option][aria-checked="true"]');
    const indicator = $(".theme-switcher .theme-indicator");
    if (!activeBtn || !indicator) return;
    indicator.style.width = `${activeBtn.offsetWidth}px`;
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function updateThemeLabels() {
    const group = $("[data-theme-group]");
    const copy = themeLabels[language] || themeLabels.zh;
    if (group) group.setAttribute("aria-label", copy.group);
    $$("[data-theme-option]").forEach(btn => {
        const opt = btn.dataset.themeOption;
        const label = copy[opt];
        if (label) {
            btn.title = label;
            btn.setAttribute("aria-label", label);
        }
    });
}

function applyTheme(nextMode, persist = true) {
    themeMode = (nextMode === "light" || nextMode === "dark" || nextMode === "system") ? nextMode : "system";
    const prefersDark = colorSchemeMedia ? colorSchemeMedia.matches : true;
    resolvedTheme = themeMode === "system" ? (prefersDark ? "dark" : "light") : themeMode;

    const root = document.documentElement;
    root.dataset.themeMode = themeMode;
    root.dataset.theme = resolvedTheme;
    root.style.colorScheme = resolvedTheme;

    $$("[data-theme-option]").forEach(btn => {
        const selected = btn.dataset.themeOption === themeMode;
        btn.setAttribute("aria-checked", String(selected));
        btn.tabIndex = selected ? 0 : -1;
    });

    requestAnimationFrame(updateThemeIndicator);

    if (persist) {
        try {
            localStorage.setItem("tcube-theme", themeMode);
        } catch (_) {}
    }
}

(() => {
    const options = ["system", "light", "dark"];
    let initialMode = document.documentElement.dataset.themeMode || "system";
    try {
        const saved = localStorage.getItem("tcube-theme");
        if (saved === "light" || saved === "dark" || saved === "system") initialMode = saved;
    } catch (_) {}
    applyTheme(initialMode, false);

    $$("[data-theme-option]").forEach(btn => {
        btn.addEventListener("click", () => applyTheme(btn.dataset.themeOption, true));
        btn.addEventListener("keydown", event => {
            const idx = options.indexOf(btn.dataset.themeOption);
            let nextIdx;
            if (event.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
            else if (event.key === "ArrowLeft") nextIdx = (idx + options.length - 1) % options.length;
            else if (event.key === "Home") nextIdx = 0;
            else if (event.key === "End") nextIdx = options.length - 1;
            if (nextIdx !== undefined) {
                event.preventDefault();
                const nextMode = options[nextIdx];
                applyTheme(nextMode, true);
                $(`[data-theme-option="${nextMode}"]`)?.focus();
            }
        });
    });

    if (colorSchemeMedia) {
        const onSystemChange = () => {
            if (themeMode === "system") applyTheme("system", false);
        };
        if (typeof colorSchemeMedia.addEventListener === "function") {
            colorSchemeMedia.addEventListener("change", onSystemChange);
        } else if (typeof colorSchemeMedia.addListener === "function") {
            colorSchemeMedia.addListener(onSystemChange);
        }
    }
})();

const materialImages = ["cube-hover-dark.png", "cube-aurora-dark.png", "cube-idle-dark.png"];
const materialVersion = "20261122-preview";
const materialLoads = new Map();
const initialMaterialImage = $("#material-image");
let materialRequest = 0;
let materialLoading = false;
let materialFailed = false;

const materialDescriptions = {
    zh: ["悬停显现，1.1–4.0 倍放大。", "极光主题。让光线，流过每一面。", "移开指针，回到安静的玻璃轮廓。"],
    en: ["Reveal on hover. Enlarge from 1.1–4.0×.", "Aurora. A little light on every face.", "Move away. Return to a quiet glass silhouette."]
};

const materialAlt = {
    zh: ["通透玻璃主题，显示快捷图标", "极光流动主题的原生立方体", "隐藏图标的静置玻璃立方体"],
    en: ["Native glass cube with shortcut icons", "Native cube with the Aurora theme", "Resting glass cube with hidden icons"]
};

function translate(key) {
    if (key === "announcement") {
        return language === "zh"
            ? `✦ T-Cube v${latestVersion} 已发布 · 新增语音模式与新功能向导`
            : `✦ T-Cube v${latestVersion} is live · Voice Mode & What's New Guide`;
    }
    return translations[key]?.[language] ?? "";
}

function updateTabIndicator() {
    const activeTab = $('.material-tabs button[aria-selected="true"]');
    const indicator = $(".material-tabs .tab-indicator");
    if (!activeTab || !indicator) return;
    indicator.style.width = `${activeTab.offsetWidth}px`;
    indicator.style.transform = `translateX(${activeTab.offsetLeft}px)`;
}

function applyLanguage(next) {
    language = next === "en" ? "en" : "zh";
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    document.body.classList.toggle("language-en", language === "en");

    $$("[data-i18n]").forEach(element => {
        const text = translate(element.dataset.i18n);
        if (text) element.textContent = text;
    });

    $$("[data-i18n-alt]").forEach(element => {
        const alt = translate(element.dataset.i18nAlt);
        if (alt) element.alt = alt;
    });

    const control = $("[data-language]");
    if (control) {
        const span = $("span", control);
        if (span) span.textContent = language === "zh" ? "EN" : "中文";
        control.setAttribute("aria-label", language === "zh" ? "Switch to English" : "切换为中文");
    }

    document.title = language === "zh" ? "T-Cube — 3D 桌面启动器" : "T-Cube — 3D Desktop Launcher";
    const description = language === "zh"
        ? "T-Cube 是一款适用于 macOS 和 Windows 的透明 3D 桌面启动器。六面快捷入口、长按语音模式、剪贴板预测、跨端加密同步、AI 快捷指令与显示器控制，尽在一个立方体。"
        : "T-Cube is a transparent 3D desktop launcher for macOS and Windows. Six-face shortcuts, hold-to-speak Voice Mode, clipboard prediction, E2EE sync, AI shortcuts and display controls in one cube.";

    const metaDesc = $('meta[name="description"]');
    if (metaDesc) metaDesc.content = description;

    $$(".image-button").forEach(button => {
        const img = $("img", button);
        button.setAttribute("aria-label", (language === "zh" ? "查看大图：" : "Enlarge: ") + (img?.alt || ""));
    });

    const syncGroup = $("[data-sync-sample-group]");
    if (syncGroup) {
        syncGroup.setAttribute("aria-label", translate("syncSampleGroupLabel") || (language === "zh" ? "选择示例剪贴板文本" : "Choose sample clipboard text"));
    }

    const voiceGroup = $("[data-voice-scene-group]");
    if (voiceGroup) {
        voiceGroup.setAttribute("aria-label", translate("voiceSceneGroupLabel") || (language === "zh" ? "选择语音场景示例" : "Choose a voice scenario"));
    }

    renderAIExample();
    updateThemeLabels();
    updateMaterialCopy();
    showReleaseStatus();
    if (typeof renderSyncDemo === "function") renderSyncDemo();
    if (typeof renderVoiceDemo === "function") renderVoiceDemo();
    requestAnimationFrame(() => {
        updateTabIndicator();
        updateThemeIndicator();
    });

    try {
        localStorage.setItem("tcube-language", language);
    } catch (_) {}
}

function updateMaterialCopy() {
    const captionEl = $("#material-caption");
    if (captionEl) {
        captionEl.textContent = materialLoading
            ? (language === "zh" ? "正在加载预览…" : "Loading preview…")
            : materialFailed
                ? (language === "zh" ? "预览加载失败，请再次选择重试。" : "Preview could not load. Select a tab to retry.")
                : materialDescriptions[language][selectedMaterial];
    }
    const imgEl = $("#material-image");
    if (imgEl) {
        imgEl.alt = materialAlt[language][selectedMaterial];
    }
}

function loadMaterial(index) {
    if (materialLoads.has(index)) return materialLoads.get(index);
    const image = index === 0 ? initialMaterialImage : new Image(1120, 840);
    image.decoding = "async";
    image.className = "hero-cube";
    const source = new URL("assets/" + materialImages[index] + "?v=" + materialVersion, document.baseURI).href;
    if (image.src !== source) image.src = source;
    const loading = image.decode().then(() => image).catch(error => {
        materialLoads.delete(index);
        throw error;
    });
    materialLoads.set(index, loading);
    return loading;
}

function selectMaterial(index, moveFocus = false, emitPulse = false) {
    const request = ++materialRequest;
    const preview = $("#material-preview");
    const heroArt = $(".hero-art");
    if (!preview) return;
    if (moveFocus) $(`[data-material="${index}"]`)?.focus();
    materialLoading = true;
    materialFailed = false;
    preview.setAttribute("aria-busy", "true");
    updateMaterialCopy();

    return loadMaterial(index).then(image => {
        if (request !== materialRequest) return;
        selectedMaterial = index;
        image.id = "material-image";
        preview.replaceChildren(image);
        $$("[data-material]").forEach((button, i) => {
            button.setAttribute("aria-selected", String(index === i));
            button.tabIndex = index === i ? 0 : -1;
        });
        if (heroArt) heroArt.dataset.activeMaterial = String(index);
        preview.setAttribute("aria-labelledby", "material-tab-" + index);
        materialLoading = false;
        preview.setAttribute("aria-busy", "false");
        updateMaterialCopy();
        updateTabIndicator();
        if (emitPulse && typeof triggerFieldPulse === "function") {
            triggerFieldPulse(index === 1 ? "aurora" : "default");
        }
    }).catch(() => {
        if (request !== materialRequest) return;
        materialLoading = false;
        materialFailed = true;
        preview.setAttribute("aria-busy", "false");
        updateMaterialCopy();
    });
}

$$("[data-material]").forEach((button, index) => {
    button.addEventListener("click", () => selectMaterial(index, false, true));
    button.addEventListener("keydown", event => {
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % 3;
        if (event.key === "ArrowLeft") next = (index + 2) % 3;
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = 2;
        if (next !== undefined) {
            event.preventDefault();
            selectMaterial(next, true, true);
        }
    });
});

function setupAIExample() {
    const result = $(".ai-result");
    if (!result) return () => {};
    const output = result.querySelector("textarea");
    const status = result.querySelector('[role="status"]');
    const modes = result.querySelectorAll("[aria-pressed]");
    const copy = result.querySelector('[data-i18n="aiCopy"]');
    const drafts = new Map();
    let mode = "aiTasks";
    const key = () => language + "-" + mode;
    function updateActions() {
        status.textContent = "";
        copy.disabled = !output.value.trim();
    }
    function render() {
        modes.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.i18n === mode)));
        output.value = drafts.get(key()) ?? (mode === "aiTasks"
            ? [translate("aiFirst"), translate("aiSecond")].join("\n")
            : translate("aiSummaryResult"));
        updateActions();
    }
    modes.forEach(button => button.addEventListener("click", () => {
        mode = button.dataset.i18n;
        render();
    }));
    output.addEventListener("input", () => {
        drafts.set(key(), output.value);
        updateActions();
    });
    result.querySelector('[data-i18n="aiReset"]').addEventListener("click", () => {
        drafts.delete(key());
        render();
    });
    copy.addEventListener("click", async () => {
        const text = output.value;
        if (!text.trim()) return;
        let message;
        try {
            await navigator.clipboard.writeText(text);
            message = "aiCopied";
        } catch {
            message = "aiCopyFailed";
        }
        if (output.value === text) status.textContent = translate(message);
    });
    return render;
}

const renderAIExample = setupAIExample();
const langToggle = $("[data-language]");
if (langToggle) {
    langToggle.addEventListener("click", () => applyLanguage(language === "zh" ? "en" : "zh"));
}

try {
    if (localStorage.getItem("tcube-language") === "en") language = "en";
} catch (_) {}

applyLanguage(language);
selectMaterial(0);
materialImages.forEach((_, index) => loadMaterial(index).catch(() => {}));
window.addEventListener("resize", () => requestAnimationFrame(() => {
    updateTabIndicator();
    updateThemeIndicator();
}), { passive: true });
document.fonts?.ready?.then(() => requestAnimationFrame(() => {
    updateTabIndicator();
    updateThemeIndicator();
}));

/* Media Zoom and Motion Dialog */
const dialog = $(".media-dialog");
let dialogOpener = null;

function openMedia(src, caption) {
    if (!dialog) return;
    if (typeof dialog.showModal !== "function") {
        window.open(src, "_blank", "noopener");
        return;
    }
    const image = document.createElement("img");
    image.src = src;
    image.alt = caption;
    $(".dialog-body", dialog).replaceChildren(image);
    $(".dialog-caption", dialog).textContent = caption;
    dialogOpener = document.activeElement;
    dialog.showModal();
    $("[data-close]", dialog)?.focus();
}

$$("[data-zoom]").forEach(button => button.addEventListener("click", () => {
    const image = $("img", button);
    if (image) openMedia(image.currentSrc || image.src, image.alt);
}));

$("[data-motion]")?.addEventListener("click", () => {
    openMedia("assets/mac-edge-dock.gif", language === "zh" ? "macOS 原生贴边吸附与恢复动效" : "Native macOS edge docking and reveal");
});

$("[data-close]")?.addEventListener("click", () => dialog?.close());

if (dialog) {
    dialog.addEventListener("click", event => {
        if (event.target === dialog) {
            const r = dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) {
                dialog.close();
            }
        }
    });
    dialog.addEventListener("close", () => {
        $(".dialog-body", dialog).replaceChildren();
        dialogOpener?.focus();
    });
}

/* Smooth Inertia 3D Parallax Tilt on Hero Cube */
(() => {
    const art = $(".hero-art");
    if (!art || prefersReducedMotion || !window.matchMedia("(hover: hover)").matches) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let rafId = null;

    function tick() {
        currentX += (targetX - currentX) * 0.1;
        currentY += (targetY - currentY) * 0.1;
        art.style.setProperty("--tilt-x", currentX.toFixed(3) + "deg");
        art.style.setProperty("--tilt-y", currentY.toFixed(3) + "deg");

        if (Math.abs(targetX - currentX) > 0.015 || Math.abs(targetY - currentY) > 0.015) {
            rafId = requestAnimationFrame(tick);
        } else {
            rafId = null;
        }
    }

    function ensureTick() {
        if (!rafId) rafId = requestAnimationFrame(tick);
    }

    art.addEventListener("pointermove", event => {
        const r = art.getBoundingClientRect();
        targetX = ((event.clientX - r.left) / r.width - 0.5) * 9;
        targetY = -((event.clientY - r.top) / r.height - 0.5) * 7;
        ensureTick();
    }, { passive: true });

    art.addEventListener("pointerleave", () => {
        targetX = 0;
        targetY = 0;
        ensureTick();
    });
})();

/* Cursor Spotlight Borders across Bento / Gesture / Download Cards */
(() => {
    if (prefersReducedMotion || !window.matchMedia("(hover: hover)").matches) return;

    const cards = $$(".bento-card, .sync-step-card, .gesture-card, .download-platform");
    let pendingEvent = null;
    let scheduled = false;

    function updateSpotlight() {
        scheduled = false;
        if (!pendingEvent) return;
        const { clientX, clientY } = pendingEvent;
        for (const card of cards) {
            const rect = card.getBoundingClientRect();
            if (
                clientX >= rect.left - 120 &&
                clientX <= rect.right + 120 &&
                clientY >= rect.top - 120 &&
                clientY <= rect.bottom + 120
            ) {
                card.style.setProperty("--mouse-x", `${clientX - rect.left}px`);
                card.style.setProperty("--mouse-y", `${clientY - rect.top}px`);
            }
        }
    }

    window.addEventListener("pointermove", event => {
        pendingEvent = event;
        if (!scheduled) {
            scheduled = true;
            requestAnimationFrame(updateSpotlight);
        }
    }, { passive: true });
})();

// Open the disclosure before native fragment navigation positions the page.
(() => {
    for (const id of ["ai-details", "voice-details"]) {
        const details = $("#" + id);
        if (!details) continue;
        const hash = "#" + id;
        const reveal = () => {
            details.open = true;
            details.querySelector("summary")?.focus({ preventScroll: true });
        };
        $(`a[href="${hash}"]`)?.addEventListener("click", event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (location.hash === hash) {
                event.preventDefault();
                reveal();
                details.scrollIntoView({ block: "start" });
            } else {
                details.open = true;
            }
        });
        const revealFragment = () => {
            if (location.hash === hash) reveal();
        };
        window.addEventListener("hashchange", revealFragment);
        revealFragment();
    }
})();

/* Scroll Choreography: Header State, Progress Hairline, Active Nav & Section Reveals */
(() => {
    const header = $(".site-header");
    const navLinks = $$(".nav-inner nav a");
    const sections = ["#experience", "#voice", "#ai", "#sync", "#details", "#download"]
        .map(id => $(id))
        .filter(Boolean);

    function syncScroll() {
        const y = window.scrollY;
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const progress = Math.min(1, Math.max(0, y / maxScroll));

        if (header) {
            header.classList.toggle("is-scrolled", y > 24);
            header.style.setProperty("--scroll-progress", progress.toFixed(4));
        }

        let currentId = "";
        for (const section of sections) {
            const rect = section.getBoundingClientRect();
            if (rect.top <= window.innerHeight * 0.42) {
                currentId = "#" + section.id;
            }
        }
        navLinks.forEach(link => {
            link.classList.toggle("is-active", link.getAttribute("href") === currentId);
        });
    }

    let scrollRaf = false;
    window.addEventListener("scroll", () => {
        if (!scrollRaf) {
            scrollRaf = true;
            requestAnimationFrame(() => {
                scrollRaf = false;
                syncScroll();
            });
        }
    }, { passive: true });
    syncScroll();

    const revealItems = $$(".reveal-item");
    if (prefersReducedMotion || !("IntersectionObserver" in window)) {
        revealItems.forEach(el => el.classList.add("is-revealed"));
        return;
    }

    const observer = new IntersectionObserver(entries => {
        let batchIndex = 0;
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const el = entry.target;
            const delay = Math.min(batchIndex * 55, 220);
            el.style.transitionDelay = `${delay}ms`;
            el.classList.add("is-revealed");
            batchIndex++;
            observer.unobserve(el);
        });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.06 });

    revealItems.forEach(el => observer.observe(el));
})();

/* Dynamic Release Metadata */
function showReleaseStatus() {
    const el = $("[data-release-status]");
    if (el) {
        el.textContent = releaseState === "unavailable"
            ? (language === "zh" ? "暂时无法刷新版本，请稍后再试。" : "Unable to refresh the version. Please try again later.")
            : "";
    }
}

// Keep the native COS navigation independent of analytics, including middle clicks.
function reportDownload(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "click" ? 0 : 1)) return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest("a[data-download]");
    if (!link) return;
    const match = link.href.match(/^https:\/\/download\.gd306\.cn\/t-cube\/(\d+\.\d+\.\d+)\//);
    if (!match) return;
    const eventId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("");
    fetch("/api/feedback/downloads", {
        method: "POST", keepalive: true, credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_id: eventId, platform: link.dataset.download, version: match[1] })
    }).catch(() => {});
}
document.addEventListener("click", reportDownload);
document.addEventListener("auxclick", reportDownload);

function applyRelease(data) {
    if (!data || !/^\d+\.\d+\.\d+$/.test(data.version) || !Array.isArray(data.assets)) throw new Error("Invalid release data");
    const findAsset = name => data.assets.find(asset =>
        asset?.name === name && asset.url === `https://download.gd306.cn/t-cube/${data.version}/${name}` &&
        Number.isSafeInteger(asset.size) && asset.size > 0);
    const mac = findAsset(`T-Cube-${data.version}-macos-arm64.dmg`);
    const windows = findAsset(`T-Cube-${data.version}-windows-x64-setup.exe`);
    const sums = findAsset("SHA256SUMS.txt");
    if (!mac || !windows || !sums) throw new Error("Incomplete release");

    latestVersion = data.version;
    for (const [platform, asset] of [["macos", mac], ["windows", windows]]) {
        $$(`[data-download="${platform}"]`).forEach(link => link.href = asset.url);
        const sizeEl = $(`[data-size="${platform}"]`);
        if (sizeEl) sizeEl.textContent = (asset.size / 1048576).toFixed(1) + " MB";
    }
    $$("[data-version]").forEach(el => el.textContent = "v" + data.version);
    const announcementEl = $('[data-i18n="announcement"]');
    if (announcementEl) announcementEl.textContent = translate("announcement");

    const checksumLink = $("[data-checksums]");
    if (checksumLink) checksumLink.href = sums.url;
    releaseState = "current";
    showReleaseStatus();
}

fetch("release.json", { cache: "no-cache" })
    .then(res => { if (!res.ok) throw new Error("Fetch failed"); return res.json(); })
    .then(applyRelease)
    .catch(() => { releaseState = "unavailable"; showReleaseStatus(); });

/* Antigravity Gravitational Ring & Poisson-Disk Micro-Capsule Field (Dark + Antigravity Light Palettes) */
(() => {
    if (prefersReducedMotion) return;

    function poissonDiskSample(width, height, minDist, maxSamples) {
        const cellSize = minDist / Math.SQRT2;
        const gridW = Math.max(1, Math.ceil(width / cellSize));
        const gridH = Math.max(1, Math.ceil(height / cellSize));
        const grid = new Int32Array(gridW * gridH).fill(-1);
        const points = [];
        const active = [];

        function addPoint(x, y) {
            const idx = points.length;
            points.push({
                bx: x,
                by: y,
                seed: Math.random() * Math.PI * 2,
                sizeBias: 0.78 + Math.random() * 0.45
            });
            active.push(idx);
            const gx = Math.floor(x / cellSize);
            const gy = Math.floor(y / cellSize);
            if (gx >= 0 && gx < gridW && gy >= 0 && gy < gridH) {
                grid[gy * gridW + gx] = idx;
            }
        }

        addPoint(width * 0.5, height * 0.5);

        while (active.length > 0 && points.length < maxSamples) {
            const randIdx = Math.floor(Math.random() * active.length);
            const p = points[active[randIdx]];
            let found = false;

            for (let k = 0; k < 18; k++) {
                const angle = Math.random() * Math.PI * 2;
                const dist = minDist * (1 + Math.random());
                const nx = p.bx + Math.cos(angle) * dist;
                const ny = p.by + Math.sin(angle) * dist;

                if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;

                const gx = Math.floor(nx / cellSize);
                const gy = Math.floor(ny / cellSize);
                let ok = true;

                for (let oy = -2; oy <= 2 && ok; oy++) {
                    const cy = gy + oy;
                    if (cy < 0 || cy >= gridH) continue;
                    for (let ox = -2; ox <= 2; ox++) {
                        const cx = gx + ox;
                        if (cx < 0 || cx >= gridW) continue;
                        const neighborIdx = grid[cy * gridW + cx];
                        if (neighborIdx !== -1) {
                            const np = points[neighborIdx];
                            const dx = np.bx - nx;
                            const dy = np.by - ny;
                            if (dx * dx + dy * dy < minDist * minDist) {
                                ok = false;
                                break;
                            }
                        }
                    }
                }

                if (ok) {
                    addPoint(nx, ny);
                    found = true;
                    break;
                }
            }

            if (!found) {
                active.splice(randIdx, 1);
            }
        }

        return points;
    }

    function createAntigravityField(canvas, options) {
        if (!canvas) return null;
        const ctx = canvas.getContext("2d", { alpha: true });
        if (!ctx) return null;

        let width = 0;
        let height = 0;
        let points = [];
        let isRunning = false;
        let isVisible = true;
        let rafId = null;
        let startTime = performance.now();
        let lastFrame = startTime;

        const ring = { x: options.baseX, y: options.baseY, tx: options.baseX, ty: options.baseY };
        const pointer = { active: false, nx: options.baseX, ny: options.baseY };
        let pulse = { active: false, start: 0, mode: "default" };

        function rebuildPoints() {
            const isMobile = width < 680;
            const minDist = isMobile ? options.mobileSpacing : options.desktopSpacing;
            const maxCount = isMobile ? options.mobileCap : options.desktopCap;
            points = poissonDiskSample(width, height, minDist, maxCount);
        }

        function resize() {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            width = rect.width;
            height = rect.height;
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            rebuildPoints();
        }

        function triggerPulse(mode = "default") {
            pulse = { active: true, start: performance.now(), mode };
        }

        function smoothstep(edge0, edge1, x) {
            const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
            return t * t * (3 - 2 * t);
        }

        function drawFrame(now) {
            if (!isRunning) return;

            const isLight = resolvedTheme === "light";
            const elapsed = (now - startTime) * 0.001;
            const dt = Math.min(0.05, (now - lastFrame) * 0.001);
            lastFrame = now;

            const idleX = options.baseX + Math.sin(elapsed * 0.38) * 0.12 + Math.cos(elapsed * 0.19) * 0.05;
            const idleY = options.baseY + Math.cos(elapsed * 0.31) * 0.10 + Math.sin(elapsed * 0.23) * 0.04;

            ring.tx = pointer.active ? pointer.nx : idleX;
            ring.ty = pointer.active ? pointer.ny : idleY;

            const followRate = 1 - Math.exp(-(pointer.active ? 5.2 : 2.1) * dt);
            ring.x += (ring.tx - ring.x) * followRate;
            ring.y += (ring.ty - ring.y) * followRate;

            const cx = ring.x * width;
            const cy = ring.y * height;
            const minDim = Math.min(width, height);
            const ringRadius = minDim * (options.ringRadiusRatio + Math.sin(elapsed * 0.85) * 0.025);
            const ringWidth = minDim * options.ringWidthRatio;

            let shockRadius = -1;
            let shockAlpha = 0;
            if (pulse.active) {
                const age = (now - pulse.start) * 0.001;
                if (age > 1.35) {
                    pulse.active = false;
                } else {
                    shockRadius = age * Math.max(width, height) * 0.72;
                    shockAlpha = (1 - age / 1.35);
                }
            }

            ctx.clearRect(0, 0, width, height);

            const baseOpacity = isLight ? options.baseOpacity * 0.78 : options.baseOpacity;

            for (let i = 0; i < points.length; i++) {
                const p = points[i];

                const driftX = Math.sin(elapsed * 0.7 + p.seed) * 4.5;
                const driftY = Math.cos(elapsed * 0.62 + p.seed * 1.3) * 4.5;
                const px = p.bx + driftX;
                const py = p.by + driftY;

                const dx = px - cx;
                const dy = py - cy;
                const dist = Math.hypot(dx, dy) || 0.0001;
                const dirX = dx / dist;
                const dirY = dy / dist;

                const angle = Math.atan2(dy, dx);
                const wobble =
                    Math.sin(angle * 3 + elapsed * 1.15) * (ringWidth * 0.28) +
                    Math.cos(angle * 5 - elapsed * 0.85) * (ringWidth * 0.16);
                const effDist = dist + wobble;

                const bandOuter = smoothstep(ringRadius - ringWidth * 1.4, ringRadius, effDist) -
                                  smoothstep(ringRadius, ringRadius + ringWidth * 1.1, effDist);
                const bandCore = smoothstep(ringRadius - ringWidth * 0.45, ringRadius, effDist) -
                                 smoothstep(ringRadius, ringRadius + ringWidth * 0.45, effDist);
                const band = Math.max(0, bandOuter * 0.85 + bandCore * 1.15);

                let shockBoost = 0;
                if (pulse.active) {
                    const sd = Math.abs(dist - shockRadius);
                    if (sd < 90) {
                        shockBoost = (1 - sd / 90) * shockAlpha;
                    }
                }

                const energy = Math.min(1, band + shockBoost * 0.9);
                const disp = energy * (minDim * 0.022);
                const tangX = -dirY;
                const tangY = dirX;
                const drawX = px + dirX * disp + tangX * energy * 4;
                const drawY = py + dirY * disp + tangY * energy * 4;

                const len = (1.5 + energy * 7.2) * p.sizeBias;
                const thickness = (1.2 + energy * 1.45) * p.sizeBias;
                const alpha = Math.min(0.95, baseOpacity + energy * (isLight ? 0.76 : 0.68));

                let r, g, b;
                if (isLight) {
                    // Antigravity light spectrum: cobalt (#2c64ed) on one arc, warm coral/gold (#f84242 -> #f59e0b) on the opposite arc
                    const warmMix = Math.cos(angle + Math.PI * 0.82 - elapsed * 0.22) * 0.5 + 0.5;
                    if (pulse.active && pulse.mode === "aurora" && shockBoost > 0.2) {
                        r = 16; g = 185; b = 129;
                    } else if (energy > 0.16) {
                        if (warmMix > 0.55) {
                            const goldMix = (warmMix - 0.55) / 0.45;
                            r = Math.round(248 - goldMix * 3);
                            g = Math.round(66 + goldMix * 130);
                            b = Math.round(66 - goldMix * 56);
                        } else {
                            r = 44;
                            g = Math.round(100 + warmMix * 30);
                            b = 237;
                        }
                    } else {
                        r = 88;
                        g = 96;
                        b = 114;
                    }
                } else {
                    const directional = Math.cos(angle - elapsed * 0.5) * 0.5 + 0.5;
                    if (pulse.active && pulse.mode === "aurora" && shockBoost > 0.2) {
                        r = 95; g = 232; b = 200;
                    } else if (energy > 0.52) {
                        r = Math.round(56 + directional * 57);
                        g = Math.round(137 + directional * 52);
                        b = 250;
                    } else if (energy > 0.14) {
                        r = Math.round(48 + directional * 65);
                        g = Math.round(116 + directional * 21);
                        b = 255;
                    } else {
                        r = 128;
                        g = 148;
                        b = 186;
                    }
                }

                ctx.save();
                ctx.translate(drawX, drawY);
                ctx.rotate(angle + Math.PI * 0.5 * (0.25 + energy * 0.25));
                ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
                ctx.beginPath();
                if (typeof ctx.roundRect === "function") {
                    ctx.roundRect(-len * 0.5, -thickness * 0.5, len, thickness, thickness * 0.5);
                } else {
                    ctx.rect(-len * 0.5, -thickness * 0.5, len, thickness);
                }
                ctx.fill();
                ctx.restore();
            }

            rafId = requestAnimationFrame(drawFrame);
        }

        function start() {
            if (isRunning || !isVisible || document.hidden) return;
            isRunning = true;
            lastFrame = performance.now();
            rafId = requestAnimationFrame(drawFrame);
        }

        function stop() {
            isRunning = false;
            if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        }

        const container = canvas.parentElement || canvas;
        window.addEventListener("pointermove", event => {
            const rect = canvas.getBoundingClientRect();
            if (
                event.clientX >= rect.left &&
                event.clientX <= rect.right &&
                event.clientY >= rect.top &&
                event.clientY <= rect.bottom
            ) {
                pointer.nx = (event.clientX - rect.left) / Math.max(1, rect.width);
                pointer.ny = (event.clientY - rect.top) / Math.max(1, rect.height);
                pointer.active = true;
            } else {
                pointer.active = false;
            }
        }, { passive: true });

        window.addEventListener("pointerleave", () => {
            pointer.active = false;
        });

        container.addEventListener("click", event => {
            if (event.target.closest("a, button")) return;
            const rect = canvas.getBoundingClientRect();
            pointer.nx = (event.clientX - rect.left) / Math.max(1, rect.width);
            pointer.ny = (event.clientY - rect.top) / Math.max(1, rect.height);
            triggerPulse();
        });

        window.addEventListener("resize", resize, { passive: true });

        if ("IntersectionObserver" in window) {
            new IntersectionObserver(entries => {
                isVisible = entries[0].isIntersecting;
                if (isVisible && !document.hidden) start();
                else stop();
            }, { threshold: 0.01 }).observe(canvas);
        }

        document.addEventListener("visibilitychange", () => {
            if (document.hidden) stop();
            else start();
        });

        resize();
        start();

        return { triggerPulse };
    }

    const heroField = createAntigravityField(document.getElementById("gravity-canvas"), {
        baseX: 0.69,
        baseY: 0.48,
        ringRadiusRatio: 0.34,
        ringWidthRatio: 0.16,
        baseOpacity: 0.14,
        desktopSpacing: 34,
        desktopCap: 1200,
        mobileSpacing: 44,
        mobileCap: 380
    });

    createAntigravityField(document.getElementById("download-canvas"), {
        baseX: 0.5,
        baseY: 0.5,
        ringRadiusRatio: 0.38,
        ringWidthRatio: 0.18,
        baseOpacity: 0.09,
        desktopSpacing: 44,
        desktopCap: 550,
        mobileSpacing: 52,
        mobileCap: 220
    });

    if (heroField) {
        triggerFieldPulse = mode => heroField.triggerPulse(mode);
    }
})();

// Pause CSS idle effects when hero is offscreen or tab hidden
(() => {
    const stage = $(".hero-shell");
    if (!stage) return;
    let visible = true;
    const synchronize = () => stage.classList.toggle("effects-paused", !visible || document.hidden);
    if ("IntersectionObserver" in window) {
        new IntersectionObserver(entries => {
            visible = entries[0].isIntersecting;
            synchronize();
        }).observe(stage);
    }
    document.addEventListener("visibilitychange", synchronize);
    synchronize();
})();

/* Cross-Device E2EE Clipboard Sync Interactive Demo */
(() => {
    const demoRoot = $("#sync-demo");
    if (!demoRoot) return;

    const samples = {
        sql: {
            text: "SELECT id, status FROM orders WHERE paid_at >= CURRENT_DATE LIMIT 20;",
            sensitive: false,
            room: "9f4c2a1b…8e7d6c5a",
            blob: "AES-256-GCM · Qk9Y+7vL4mP2nR8xT1wZ9dF3k…"
        },
        cmd: {
            text: "ssh -L 8789:127.0.0.1:8789 ops@tcube.gd306.cn",
            sensitive: false,
            room: "9f4c2a1b…8e7d6c5a",
            blob: "AES-256-GCM · R3pT8mN5vK1cQ9xL2fJ7yW4bD…"
        },
        url: {
            text: "https://tcube.gd306.cn/#sync",
            sensitive: false,
            room: "9f4c2a1b…8e7d6c5a",
            blob: "AES-256-GCM · Y7xK2mN9pL4qR6vT3wZ8bC5dF…"
        },
        secret: {
            text: "sk-proj-demo00000000000000000000",
            sensitive: true,
            room: "9f4c2a1b…8e7d6c5a",
            blob: "AES-256-GCM · M4nP8qR2vT7xY9zA1bC3dE5fG…"
        }
    };

    const preservedClipboard = {
        mac: "npm run verify:clipboard-sync",
        win: "C:\\Users\\dev\\workspace\\t-cube\\windows"
    };

    const state = {
        sampleId: "sql",
        direction: "mac-to-win",
        autoApply: true,
        phase: "delivered",
        manualOverride: false,
        macClipboard: samples.sql.text,
        winClipboard: samples.sql.text,
        macBadgeMode: "copied",
        winBadgeMode: "ready",
        macHistory: [
            { text: samples.sql.text, from: "local", timeZh: "刚刚", timeEn: "Just now" },
            { text: "docker compose logs -f api-gateway", from: "Windows-PC" }
        ],
        winHistory: [
            { text: samples.sql.text, from: "MacBook Pro", highlighted: true },
            { text: preservedClipboard.win, from: "local", timeZh: "3 分钟前", timeEn: "3m ago" }
        ]
    };

    let runId = 0;
    let timers = [];

    function clearTimers() {
        timers.forEach(id => clearTimeout(id));
        timers = [];
    }

    function pushHistory(list, entry) {
        const filtered = list.filter(item => item.text !== entry.text || item.from !== entry.from);
        return [entry, ...filtered.map(item => ({ ...item, highlighted: false }))].slice(0, 3);
    }

    function renderHistoryList(listEl, items) {
        if (!listEl) return;
        const frag = document.createDocumentFragment();
        items.forEach(item => {
            const li = document.createElement("li");
            li.className = "sync-history-item" + (item.highlighted ? " is-highlighted" : "");
            const textSpan = document.createElement("span");
            textSpan.className = "sync-history-text";
            textSpan.textContent = item.text;
            li.appendChild(textSpan);

            const metaSpan = document.createElement("span");
            if (item.from === "local") {
                metaSpan.className = "sync-history-meta";
                const prefix = language === "zh" ? "本机" : "Local";
                const time = language === "zh" ? (item.timeZh || "刚刚") : (item.timeEn || "Just now");
                metaSpan.textContent = `${prefix} · ${time}`;
            } else {
                metaSpan.className = "sync-device-badge";
                metaSpan.textContent = `[${item.from}]`;
            }
            li.appendChild(metaSpan);
            frag.appendChild(li);
        });
        listEl.replaceChildren(frag);
    }

    function badgeLabel(mode, platform) {
        if (mode === "copied") {
            return language === "zh" ? "已复制" : "Copied";
        }
        if (mode === "ready") {
            if (platform === "win") return language === "zh" ? "可直接 Ctrl+V" : "Ready for Ctrl+V";
            return language === "zh" ? "可直接 ⌘V" : "Ready for ⌘V";
        }
        if (mode === "kept") {
            return language === "zh" ? "已有内容未被覆盖" : "Clipboard preserved";
        }
        return language === "zh" ? "本机保留" : "Local";
    }

    function applyAutoApplyView() {
        const sample = samples[state.sampleId] || samples.sql;
        if (state.phase !== "delivered") return;
        const isMacToWin = state.direction === "mac-to-win";
        if (isMacToWin) {
            state.winClipboard = state.autoApply ? sample.text : preservedClipboard.win;
            state.winBadgeMode = state.autoApply ? "ready" : "kept";
        } else {
            state.macClipboard = state.autoApply ? sample.text : preservedClipboard.mac;
            state.macBadgeMode = state.autoApply ? "ready" : "kept";
        }
    }

    renderSyncDemo = () => {
        const sample = samples[state.sampleId] || samples.sql;
        const isMacToWin = state.direction === "mac-to-win";
        const isZh = language === "zh";

        demoRoot.dataset.syncStage = state.phase;

        $$("[data-sync-sample]").forEach(btn => {
            btn.setAttribute("aria-pressed", String(btn.dataset.syncSample === state.sampleId));
        });

        const switchBtn = $("[data-sync-auto-apply]", demoRoot);
        if (switchBtn) {
            switchBtn.setAttribute("aria-checked", String(state.autoApply));
        }

        const macCard = $('[data-sync-device="mac"]', demoRoot);
        const winCard = $('[data-sync-device="win"]', demoRoot);
        macCard?.classList.toggle("is-active-source", isMacToWin);
        macCard?.classList.toggle("is-active-target", !isMacToWin);
        winCard?.classList.toggle("is-active-source", !isMacToWin);
        winCard?.classList.toggle("is-active-target", isMacToWin);

        const macRole = $("[data-sync-mac-role]", demoRoot);
        const winRole = $("[data-sync-win-role]", demoRoot);
        if (macRole) {
            macRole.textContent = isMacToWin ? (isZh ? "发送端 ⌘C" : "Sender ⌘C") : (isZh ? "接收端 ⌘V" : "Receiver ⌘V");
            macRole.classList.toggle("is-target", !isMacToWin);
        }
        if (winRole) {
            winRole.textContent = isMacToWin ? (isZh ? "接收端 Ctrl+V" : "Receiver Ctrl+V") : (isZh ? "发送端 Ctrl+C" : "Sender Ctrl+C");
            winRole.classList.toggle("is-target", isMacToWin);
        }

        const macClipLabel = $("[data-sync-mac-clip-label]", demoRoot);
        const winClipLabel = $("[data-sync-win-clip-label]", demoRoot);
        if (macClipLabel) macClipLabel.textContent = isZh ? "系统剪贴板" : "System Clipboard";
        if (winClipLabel) winClipLabel.textContent = isZh ? "系统剪贴板" : "System Clipboard";

        const macHistTitle = $("[data-sync-mac-history-title]", demoRoot);
        const winHistTitle = $("[data-sync-win-history-title]", demoRoot);
        if (macHistTitle) macHistTitle.textContent = isZh ? "最近剪贴板历史" : "Recent Clipboard History";
        if (winHistTitle) winHistTitle.textContent = isZh ? "最近剪贴板历史" : "Recent Clipboard History";

        const macClipEl = $("[data-sync-mac-clipboard]", demoRoot);
        const winClipEl = $("[data-sync-win-clipboard]", demoRoot);
        if (macClipEl) macClipEl.textContent = state.macClipboard;
        if (winClipEl) winClipEl.textContent = state.winClipboard;

        const macBadge = $("[data-sync-mac-clip-state]", demoRoot);
        const winBadge = $("[data-sync-win-clip-state]", demoRoot);
        if (macBadge) {
            macBadge.textContent = badgeLabel(state.macBadgeMode, "mac");
            macBadge.classList.toggle("is-ready", state.macBadgeMode === "ready");
            macBadge.classList.toggle("is-kept", state.macBadgeMode === "kept");
        }
        if (winBadge) {
            winBadge.textContent = badgeLabel(state.winBadgeMode, "win");
            winBadge.classList.toggle("is-ready", state.winBadgeMode === "ready");
            winBadge.classList.toggle("is-kept", state.winBadgeMode === "kept");
        }

        renderHistoryList($("[data-sync-mac-history]", demoRoot), state.macHistory);
        renderHistoryList($("[data-sync-win-history]", demoRoot), state.winHistory);

        const beam = $("[data-sync-beam]", demoRoot);
        const beamDir = $("[data-sync-beam-dir]", demoRoot);
        if (beam) {
            beam.classList.toggle("is-forward", isMacToWin);
            beam.classList.toggle("is-reverse", !isMacToWin);
            beam.classList.toggle("is-animating", state.phase === "relaying");
            beam.classList.toggle("is-blocked", state.phase === "blocked");
        }
        if (beamDir) {
            beamDir.textContent = state.phase === "blocked" ? "!" : (isMacToWin ? "→" : "←");
        }

        const cipherBox = $("[data-sync-cipher-preview]", demoRoot);
        if (cipherBox) {
            const rows = $$(".sync-cipher-row code", cipherBox);
            const noteEl = $(".sync-cipher-note", cipherBox);
            if (state.phase === "blocked") {
                if (rows[0]) rows[0].textContent = isZh ? "未建立连接（本地拦截）" : "No request (blocked locally)";
                if (rows[1]) rows[1].textContent = isZh ? "已跳过疑似 API Key · 0 B 上传" : "Suspected API key skipped · 0 B sent";
                if (noteEl) noteEl.textContent = isZh ? "默认开启敏感文本过滤，保护密钥不离开本机" : "Sensitive-text guard blocks keys before encryption";
            } else {
                if (rows[0]) rows[0].textContent = sample.room;
                if (rows[1]) rows[1].textContent = sample.blob;
                if (noteEl) noteEl.textContent = isZh ? "中继仅见盲密文，encKey 永不离开本机" : "Relay sees ciphertext only; encKey never leaves device";
            }
        }

        const guardBox = $("[data-sync-guard-box]", demoRoot);
        const guardNote = $("[data-sync-guard-note]", demoRoot);
        const confirmBtn = $("[data-sync-manual-confirm]", demoRoot);
        const showGuard = state.phase === "blocked";
        if (guardBox) guardBox.hidden = !showGuard;
        if (confirmBtn) confirmBtn.hidden = !showGuard;
        if (guardNote && showGuard) {
            guardNote.textContent = isZh
                ? "检测到疑似 API Key（isSensitiveText），已跳过自动同步。如需跨设备传递，可在历史记录手动确认发送。"
                : "Detected a suspected API key (isSensitiveText). Auto-sync skipped it; confirm manually per entry if you still want to relay it.";
        }

        const statusEl = $("[data-sync-status]", demoRoot);
        if (statusEl) {
            const sourceName = isMacToWin ? "MacBook Pro" : "Windows-PC";
            const targetName = isMacToWin ? "Windows-PC" : "MacBook Pro";
            const copyKey = isMacToWin ? "⌘C" : "Ctrl+C";
            const pasteKey = isMacToWin ? "Ctrl+V" : "⌘V";

            if (state.phase === "encrypting") {
                statusEl.textContent = isZh
                    ? `${sourceName} ${copyKey}：正在本地派生 HKDF-SHA256 密钥并执行 AES-256-GCM 加密…`
                    : `${sourceName} ${copyKey}: deriving HKDF-SHA256 key & encrypting locally with AES-256-GCM…`;
            } else if (state.phase === "relaying") {
                statusEl.textContent = isZh
                    ? "正在通过纯内存盲中继转发密文（tcube.gd306.cn/api/clipboard-sync）…"
                    : "Relaying opaque ciphertext through RAM-only blind relay…";
            } else if (state.phase === "blocked") {
                statusEl.textContent = isZh
                    ? `已拦截疑似敏感文本：${sourceName} 未向中继发起任何请求（可手动确认单条发送）`
                    : `Suspected secret blocked on ${sourceName}: zero network requests sent (manual override available)`;
            } else if (state.autoApply) {
                statusEl.textContent = isZh
                    ? `已送达：${sourceName} ${copyKey} → AES-256-GCM 盲中继 → ${targetName} 可直接 ${pasteKey}（已标记 [${sourceName}]）`
                    : `Delivered: ${sourceName} ${copyKey} → AES-256-GCM relay → ${targetName} ready for ${pasteKey} (badged [${sourceName}])`;
            } else {
                statusEl.textContent = isZh
                    ? `已静默入库：仅写入 ${targetName} 历史列表并标记 [${sourceName}]，当前剪贴板未被覆盖`
                    : `History-only delivery: saved to ${targetName} history with [${sourceName}] badge; active clipboard preserved`;
            }
        }
    };

    function runSyncDemo(direction, manualOverride = false) {
        clearTimers();
        const myRun = ++runId;
        const sample = samples[state.sampleId] || samples.sql;
        const isMacToWin = direction === "mac-to-win";

        state.direction = direction;
        state.manualOverride = manualOverride;

        if (isMacToWin) {
            state.macClipboard = sample.text;
            state.macBadgeMode = "copied";
            state.macHistory = pushHistory(state.macHistory, { text: sample.text, from: "local", timeZh: "刚刚", timeEn: "Just now" });
        } else {
            state.winClipboard = sample.text;
            state.winBadgeMode = "copied";
            state.winHistory = pushHistory(state.winHistory, { text: sample.text, from: "local", timeZh: "刚刚", timeEn: "Just now" });
        }

        const finishDelivery = () => {
            if (myRun !== runId) return;
            state.phase = "delivered";
            if (isMacToWin) {
                state.winHistory = pushHistory(state.winHistory, { text: sample.text, from: "MacBook Pro", highlighted: true });
            } else {
                state.macHistory = pushHistory(state.macHistory, { text: sample.text, from: "Windows-PC", highlighted: true });
            }
            applyAutoApplyView();
            renderSyncDemo();
        };

        if (prefersReducedMotion) {
            if (sample.sensitive && !manualOverride) {
                state.phase = "blocked";
                renderSyncDemo();
            } else {
                finishDelivery();
            }
            return;
        }

        state.phase = "encrypting";
        renderSyncDemo();

        timers.push(setTimeout(() => {
            if (myRun !== runId) return;
            if (sample.sensitive && !manualOverride) {
                state.phase = "blocked";
                renderSyncDemo();
                return;
            }
            state.phase = "relaying";
            renderSyncDemo();

            timers.push(setTimeout(finishDelivery, 540));
        }, 210));
    }

    $$("[data-sync-sample]", demoRoot).forEach(btn => {
        btn.addEventListener("click", () => {
            const nextId = btn.dataset.syncSample;
            if (!samples[nextId]) return;
            state.sampleId = nextId;
            runSyncDemo(state.direction, false);
        });
    });

    $$("[data-sync-trigger]", demoRoot).forEach(btn => {
        btn.addEventListener("click", () => {
            runSyncDemo(btn.dataset.syncTrigger, false);
        });
    });

    $("[data-sync-manual-confirm]", demoRoot)?.addEventListener("click", () => {
        runSyncDemo(state.direction, true);
    });

    $("[data-sync-auto-apply]", demoRoot)?.addEventListener("click", () => {
        state.autoApply = !state.autoApply;
        applyAutoApplyView();
        renderSyncDemo();
    });

    renderSyncDemo();
})();

/* Voice Mode & Clipboard Intent Prediction Interactive Demo */
(() => {
    const demoRoot = $("#voice-demo");
    if (!demoRoot) return;

    const scenes = {
        log: {
            kindZh: "堆栈与报错日志",
            kindEn: "Stack Trace / Error Log",
            clip: "ERROR 502 Bad Gateway upstream timed out (110: Connection timed out) while reading response header from upstream, server: api.internal:8080",
            routeType: "local",
            routeZh: "本地快速匹配 · 0ms 免调模型路由",
            routeEn: "Local Fast Match · 0ms without router LLM",
            transcriptZh: "“分析日志”",
            transcriptEn: "“Analyze this log”",
            resultZh: "已直接打开「分析日志」AI 浮层卡片，先展示可编辑原文以便确认无密钥后执行排查。",
            resultEn: "Opened the Log Analysis AI card directly with editable source text so you can strip secrets before running.",
            pills: [
                {
                    id: "analyzeLog",
                    labelZh: "分析日志",
                    labelEn: "Analyze Log",
                    speechZh: "“分析日志”",
                    speechEn: "“Analyze log”",
                    outcomeZh: "已命中内置 AI 动作「分析日志」→ 打开立方体旁 AI 浮层卡片（敏感原文先审核再发送）。",
                    outcomeEn: "Matched built-in Log Analysis → opened the adjacent Cube AI card (review source before sending)."
                },
                {
                    id: "incidentBrief",
                    labelZh: "故障通报",
                    labelEn: "Incident Brief",
                    speechZh: "“生成故障通报”",
                    speechEn: "“Write incident brief”",
                    outcomeZh: "已命中内置 AI 动作「故障通报」→ 将报错日志整理为影响面、根因与恢复进度通报草稿。",
                    outcomeEn: "Matched built-in Incident Brief → drafts impact, root cause and recovery status beside the cube."
                },
                {
                    id: "summarize",
                    labelZh: "提炼要点",
                    labelEn: "Summarize",
                    speechZh: "“提炼要点”",
                    speechEn: "“Summarize key points”",
                    outcomeZh: "已命中内置 AI 动作「提炼要点」→ 快速提取报错时间、节点与超时原因。",
                    outcomeEn: "Matched built-in Summarize → extracts error node, status code and timeout cause."
                }
            ]
        },
        en: {
            kindZh: "英文技术段落",
            kindEn: "English Technical Paragraph",
            clip: "On-device streaming Zipformer int8 runs completely locally via sherpa-onnx without sending raw microphone audio to any cloud server.",
            routeType: "local",
            routeZh: "本地快速匹配 · 0ms 直达内置动作",
            routeEn: "Local Fast Match · 0ms built-in action",
            transcriptZh: "“帮我中英互译”",
            transcriptEn: "“Translate this to Chinese”",
            resultZh: "已直接触发「中英互译」并在立方体旁展开结果卡，支持原地编辑、复制或粘贴回原窗口。",
            resultEn: "Triggered Translate directly beside the cube—edit inline, copy or paste back into your active app.",
            pills: [
                {
                    id: "translate",
                    labelZh: "中英互译",
                    labelEn: "Translate",
                    speechZh: "“中英互译”",
                    speechEn: "“Translate”",
                    outcomeZh: "已命中「中英互译」→ 卡片实时译为中文，点击「粘贴」直接回填原光标处。",
                    outcomeEn: "Matched Translate → translated in the Cube AI card, ready to copy or paste back."
                },
                {
                    id: "summarize",
                    labelZh: "提炼要点",
                    labelEn: "Summarize",
                    speechZh: "“提炼要点”",
                    speechEn: "“Summarize”",
                    outcomeZh: "已命中「提炼要点」→ 将英文长段浓缩为 3 条中文核心结论。",
                    outcomeEn: "Matched Summarize → condensed the paragraph into concise bullet takeaways."
                },
                {
                    id: "polish",
                    labelZh: "润色改写",
                    labelEn: "Polish",
                    speechZh: "“润色改写”",
                    speechEn: "“Polish writing”",
                    outcomeZh: "已命中「润色改写」→ 优化技术文档措辞并保留专业术语。",
                    outcomeEn: "Matched Polish → refines phrasing while preserving technical terminology."
                }
            ]
        },
        freeform: {
            kindZh: "沟通草稿 · 自由口述",
            kindEn: "Draft Note · Freeform Voice",
            clip: "明早十点上线 v0.31.0，麻烦大家提前 15 分钟把各自的回归项确认好，有问题随时在群里喊一声。",
            routeType: "ai",
            routeZh: "AI 自由口述处理 · 保留敏感确认",
            routeEn: "Freeform AI Processing · Secret guard active",
            transcriptZh: "“把这段改成礼貌简洁的英文邮件”",
            transcriptEn: "“Rewrite this into a polite, concise English email”",
            resultZh: "AI 路由器识别为自由剪贴板处理，已携口述指令打开立方体 AI 卡片并生成英文邮件草稿。",
            resultEn: "AI router recognized a freeform clipboard task and opened the Cube AI card with your spoken prompt.",
            pills: [
                {
                    id: "extractActions",
                    labelZh: "提取待办",
                    labelEn: "Extract Actions",
                    speechZh: "“提取待办”",
                    speechEn: "“Extract actions”",
                    outcomeZh: "已命中「提取待办」→ 提取 09:45 回归确认与 10:00 上线节点。",
                    outcomeEn: "Matched Extract Actions → lists the 09:45 QA check and 10:00 release milestone."
                },
                {
                    id: "polish",
                    labelZh: "润色改写",
                    labelEn: "Polish",
                    speechZh: "“润色改写”",
                    speechEn: "“Polish”",
                    outcomeZh: "已命中「润色改写」→ 生成更正式清晰的项目同步通知。",
                    outcomeEn: "Matched Polish → rewrites the note into a clear release announcement."
                },
                {
                    id: "captureTemplate",
                    labelZh: "整理成模板",
                    labelEn: "Save as Template",
                    speechZh: "“整理成模板”",
                    speechEn: "“Save as template”",
                    outcomeZh: "已命中「整理成模板」→ 抽出 {{版本号}} 与 {{上线时间}} 变量一键存入常用内容库。",
                    outcomeEn: "Matched Capture Template → extracts {{version}} and {{time}} variables for your library."
                }
            ]
        },
        direct: {
            kindZh: "无需剪贴板 · 免翻面直达",
            kindEn: "No Clipboard Needed · Direct Jump",
            clip: "（无需复制任何内容，也无需旋转立方体寻找入口，直接说出面名称、应用名或系统工具）",
            clipEn: "(No clipboard text or face rotation needed—just name a face, pinned app or built-in tool)",
            routeType: "local",
            routeZh: "纯本地直达 · 0ms 零网络请求",
            routeEn: "100% Local Jump · Zero network calls",
            transcriptZh: "“打开运维面”",
            transcriptEn: "“Open Operations face”",
            resultZh: "已纯本地匹配并直接展开立方体「运维面」四图标面板，全程零延迟、不调用任何云端接口。",
            resultEn: "Matched locally and expanded the Operations face panel immediately—zero latency, zero network calls.",
            pills: [
                {
                    id: "opsFace",
                    labelZh: "打开运维面",
                    labelEn: "Open Operations",
                    speechZh: "“打开运维面”",
                    speechEn: "“Open Operations face”",
                    outcomeZh: "已直接展开立方体「运维面」，免去手动旋转翻面。",
                    outcomeEn: "Expanded the Operations face directly without rotating the cube."
                },
                {
                    id: "clipboardHistory",
                    labelZh: "打开剪贴板",
                    labelEn: "Clipboard History",
                    speechZh: "“打开剪贴板”",
                    speechEn: "“Open clipboard history”",
                    outcomeZh: "已立刻唤出剪贴板历史窗口，支持搜索、置顶与多选合并。",
                    outcomeEn: "Opened Clipboard History immediately with search, pinning and merge."
                },
                {
                    id: "weeklyDigest",
                    labelZh: "打开每周汇总",
                    labelEn: "Weekly Digest",
                    speechZh: "“打开每周汇总”",
                    speechEn: "“Open weekly digest”",
                    outcomeZh: "已直达「每周汇总」面板，可预览自然周记录或导出 Markdown。",
                    outcomeEn: "Opened Weekly Digest to review your week or export Markdown."
                }
            ]
        }
    };

    const state = {
        sceneId: "log",
        selectedPillId: null,
        phase: "ready"
    };
    let timer = null;

    function clearTimer() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    }

    renderVoiceDemo = () => {
        const scene = scenes[state.sceneId] || scenes.log;
        const isZh = language === "zh";
        const activePill = scene.pills.find(p => p.id === state.selectedPillId) || null;

        demoRoot.dataset.voiceStage = state.phase;

        $$("[data-voice-scene]", demoRoot).forEach(btn => {
            btn.setAttribute("aria-pressed", String(btn.dataset.voiceScene === state.sceneId));
        });

        const ctxLabel = $("[data-voice-context-label]", demoRoot);
        if (ctxLabel) ctxLabel.textContent = isZh ? "当前剪贴板上下文" : "Active Clipboard Context";

        const kindEl = $("[data-voice-context-kind]", demoRoot);
        if (kindEl) kindEl.textContent = isZh ? scene.kindZh : scene.kindEn;

        const clipEl = $("[data-voice-clipboard-preview]", demoRoot);
        if (clipEl) clipEl.textContent = !isZh && scene.clipEn ? scene.clipEn : scene.clip;

        const badgeEl = $("[data-voice-route-badge]", demoRoot);
        if (badgeEl) {
            const isAI = !activePill && scene.routeType === "ai";
            badgeEl.classList.toggle("is-ai", isAI);
            badgeEl.textContent = activePill
                ? (isZh ? "预测胶囊直达 · 一键或口述触发" : "Predicted Pill · Click or speak")
                : (isZh ? scene.routeZh : scene.routeEn);
        }

        const statusEl = $("[data-voice-hud-status]", demoRoot);
        if (statusEl) {
            if (state.phase === "listening") {
                statusEl.textContent = isZh ? "正在聆听… 松手自由说话，按 Enter 执行" : "Listening… speak freely, press Enter to run";
            } else if (state.phase === "done") {
                statusEl.textContent = isZh ? "已识别并执行 · 浮层自动收起" : "Executed · HUD dismissed cleanly";
            } else {
                statusEl.textContent = isZh ? "待命 · 长按 0.4s 唤起，Enter 执行 / Esc 取消" : "Ready · Hold 0.4s, Enter to run / Esc to cancel";
            }
        }

        const transLabel = $("[data-voice-transcript-label]", demoRoot);
        if (transLabel) transLabel.textContent = isZh ? "实时语音转写" : "Live Speech Transcript";

        const transEl = $("[data-voice-transcript]", demoRoot);
        if (transEl) {
            transEl.textContent = activePill
                ? (isZh ? activePill.speechZh : activePill.speechEn)
                : (isZh ? scene.transcriptZh : scene.transcriptEn);
        }

        const predictLabel = $("[data-voice-predict-label]", demoRoot);
        if (predictLabel) {
            predictLabel.textContent = isZh ? "剪贴板预测 · 点一下或照着说" : "Predicted Actions · Click or speak";
        }

        const resultEl = $("[data-voice-result-text]", demoRoot);
        if (resultEl) {
            if (state.phase === "listening") {
                resultEl.textContent = isZh
                    ? "收音中：已临时接管 Enter / Esc，本地实时预测就绪…"
                    : "Listening: Enter / Esc captured while local predictions stay ready…";
            } else if (activePill) {
                resultEl.textContent = isZh ? activePill.outcomeZh : activePill.outcomeEn;
            } else {
                resultEl.textContent = isZh ? scene.resultZh : scene.resultEn;
            }
        }

        const pillRow = $("[data-voice-pills]", demoRoot);
        if (pillRow) {
            const frag = document.createDocumentFragment();
            scene.pills.forEach(pill => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "voice-pill" + (state.selectedPillId === pill.id ? " is-selected" : "");
                btn.textContent = isZh ? pill.labelZh : pill.labelEn;
                btn.addEventListener("click", () => {
                    clearTimer();
                    state.selectedPillId = pill.id;
                    state.phase = "done";
                    renderVoiceDemo();
                });
                frag.appendChild(btn);
            });
            pillRow.replaceChildren(frag);
        }
    };

    function simulateVoiceRun() {
        clearTimer();
        state.selectedPillId = null;
        if (prefersReducedMotion) {
            state.phase = "done";
            renderVoiceDemo();
            return;
        }
        state.phase = "listening";
        renderVoiceDemo();
        timer = setTimeout(() => {
            timer = null;
            state.phase = "done";
            renderVoiceDemo();
        }, 680);
    }

    $$("[data-voice-scene]", demoRoot).forEach(btn => {
        btn.addEventListener("click", () => {
            const nextId = btn.dataset.voiceScene;
            if (!scenes[nextId]) return;
            state.sceneId = nextId;
            simulateVoiceRun();
        });
    });

    $("[data-voice-simulate]", demoRoot)?.addEventListener("click", () => {
        simulateVoiceRun();
    });

    renderVoiceDemo();
})();
