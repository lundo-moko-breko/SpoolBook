//! Starting at login, so the Familiar keeps reporting with SpoolBook closed.
//! macOS: a LaunchAgent. Windows: the user's Run key. Linux: a systemd user
//! service.

use std::path::Path;
use std::process::Command;

pub const LABEL: &str = "app.spoolbook.familiar";

fn run(cmd: &mut Command) -> Result<(), String> {
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(target_os = "macos")]
fn plist_path() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(format!("Library/LaunchAgents/{LABEL}.plist"))
}

/// The LaunchAgent for `exe run`, logging to the Familiar's folder.
pub fn launch_agent(exe: &Path, dir: &Path) -> String {
    let esc = |p: &Path| p.display().to_string().replace('&', "&amp;").replace('<', "&lt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key><array><string>{}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>{}</string>
  <key>StandardErrorPath</key><string>{}</string>
</dict>
</plist>
"#,
        esc(exe),
        esc(&dir.join("familiar.log")),
        esc(&dir.join("familiar.log"))
    )
}

/// Starts the Familiar at login (and now).
pub fn install(exe: &Path, dir: &Path) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let p = plist_path();
        std::fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let _ = run(Command::new("launchctl").args(["unload", "-w"]).arg(&p));
        std::fs::write(&p, launch_agent(exe, dir)).map_err(|e| e.to_string())?;
        run(Command::new("launchctl").args(["load", "-w"]).arg(&p))?;
        return Ok(format!("Starts at login ({}).", p.display()));
    }
    #[cfg(windows)]
    {
        let _ = dir;
        let value = format!("\"{}\" run", exe.display());
        run(Command::new("reg").args(["add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run", "/v", "SpoolBook Familiar", "/t", "REG_SZ", "/d", &value, "/f"]))?;
        // Start now too, without a window.
        let _ = Command::new(exe).arg("run").spawn();
        return Ok("Starts at login (Windows Run key).".into());
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = dir;
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let unit_dir = home.join(".config/systemd/user");
        std::fs::create_dir_all(&unit_dir).map_err(|e| e.to_string())?;
        let unit = format!(
            "[Unit]\nDescription=SpoolBook Familiar\nAfter=network-online.target\n\n[Service]\nExecStart=\"{}\" run\nRestart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n",
            exe.display()
        );
        std::fs::write(unit_dir.join("spoolbook-familiar.service"), unit).map_err(|e| e.to_string())?;
        run(Command::new("systemctl").args(["--user", "daemon-reload"]))?;
        run(Command::new("systemctl").args(["--user", "enable", "--now", "spoolbook-familiar.service"]))?;
        Ok("Starts at login (systemd user service). On a Pi with no desktop, also run: loginctl enable-linger".into())
    }
}

/// Stops starting at login.
pub fn uninstall() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let p = plist_path();
        let _ = run(Command::new("launchctl").args(["unload", "-w"]).arg(&p));
        let _ = std::fs::remove_file(&p);
        return Ok(());
    }
    #[cfg(windows)]
    {
        let _ = run(Command::new("reg").args(["delete", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run", "/v", "SpoolBook Familiar", "/f"]));
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = run(Command::new("systemctl").args(["--user", "disable", "--now", "spoolbook-familiar.service"]));
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let _ = std::fs::remove_file(home.join(".config/systemd/user/spoolbook-familiar.service"));
        Ok(())
    }
}
