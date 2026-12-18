"""Run the management console on loopback with disposable synthetic data."""
import secrets

from device_admin_server import DeviceAdminServer, DeviceAdminStore, derive_device_id


def main():
    store = DeviceAdminStore(":memory:")
    token = secrets.token_hex(16)
    for index in range(8):
        tag = "MW"[index % 2]
        device = derive_device_id(tag, f"demo-{index}")
        platform = "macos" if tag == "M" else "windows"
        for n in range(index % 4):
            grant, _, _ = store.create_grant(
                device_id=device, platform=platform, grant_type="draw_tickets",
                payload={"amount": 10 * (n + 1)}, reason="活动奖励", idempotency_key=None,
            )
            if n == 0:
                store.ack_grants(device_id=device, grant_ids=[grant["grantId"]])
        store.claim_for_device(device_id=device, platform=platform, app_version="0.27.2", applied_grant_ids=[])

    with DeviceAdminServer(("127.0.0.1", 0), store=store, admin_token=token) as server:
        print(f"本地演示 http://127.0.0.1:{server.server_port}/console", flush=True)
        print(f"临时 Token  {token}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            store.close()


if __name__ == "__main__":
    main()
