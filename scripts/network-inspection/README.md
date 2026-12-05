# iOS network inspection scripts

For installation, simulator enrollment and proxy routing, see [Environment setup](../../docs/operate/environment-setup.md#ios-network-inspection). To capture requests, see [QA Session](../../docs/testing/qa-session.md#network-traffic). Both guides are also available in Korean under [환경 설정](../../docs/ko/operate/environment-setup.md#ios-network-inspection) and [QA 세션](../../docs/ko/testing/qa-session.md#network-traffic).

## Collector maintenance

Run `setup-collector.sh --start` again to update the installed collector. The launch agent runs as the simulator user at login. To check the service:

```sh
launchctl print "gui/$(id -u)/io.tapflow.network-inspection"
ls -l "$HOME/.tapflow/inspection-pki/agent.sock"
```

Startup errors go to `~/.tapflow/inspection-runtime/collector.stderr.log`. After restoring the host’s previous proxy routing, unload the service and remove its login job:

```sh
launchctl bootout "gui/$(id -u)/io.tapflow.network-inspection"
rm -f "$HOME/Library/LaunchAgents/io.tapflow.network-inspection.plist"
```

The CA and private key belong to the installation that created them. Before rotating them, identify the enrolled QA simulators and retire or reprovision those devices. Resetting a simulator’s whole keychain also removes unrelated app credentials.
