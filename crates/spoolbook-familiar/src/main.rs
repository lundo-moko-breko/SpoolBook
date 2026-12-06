//! `spoolbook-familiar`: pair with the Hub, then report in the background.

use std::path::PathBuf;
use std::time::Duration;

use spoolbook_familiar::{default_dir, gather, login_item, now, pair, send, Config, Tokens};

const HELP: &str = "SpoolBook Familiar: a helper near the printers that reports to your SpoolBook Hub.

Usage:
  spoolbook-familiar pair <link> [--name <name>]   Pair with the Hub (copy the link from Settings, Devices)
  spoolbook-familiar run                           Report every few minutes (what starts at login runs)
  spoolbook-familiar once                          Report once and show what was sent
  spoolbook-familiar status                        Show the pairing and what it hears
  spoolbook-familiar install                       Start at login
  spoolbook-familiar uninstall                     Stop starting at login
  spoolbook-familiar module <name> on|off          Turn an ability on or off (apple-home, network, network-sweep)
  spoolbook-familiar scan [--sweep]                Look for printers on this network now and list them
  spoolbook-familiar unpair                        Forget the Hub

Options: --dir <folder> keeps settings somewhere else.";

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let dir = take_opt(&mut args, "--dir").map(PathBuf::from).unwrap_or_else(default_dir);
    let tokens = Tokens::for_dir(&dir);
    let r = match args.first().map(String::as_str) {
        Some("pair") => {
            let name = take_opt(&mut args, "--name");
            match args.get(1) {
                Some(link) => pair(link, name.as_deref(), &dir, &tokens).map(|c| format!("Paired with {} as “{}”. Run `spoolbook-familiar install` to start at login.", c.library_name, c.name)),
                None => Err("Paste the pairing link after `pair`.".into()),
            }
        }
        Some("run") => run_loop(&dir, &tokens),
        Some("once") => once(&dir, &tokens),
        Some("status") => status(&dir, &tokens),
        Some("install") => std::env::current_exe().map_err(|e| e.to_string()).and_then(|exe| login_item::install(&exe, &dir)),
        Some("uninstall") => login_item::uninstall().map(|_| "Won't start at login any more.".into()),
        Some("scan") => {
            let sweep = args.iter().any(|a| a == "--sweep");
            Ok(show_scan(&spoolbook_familiar::network_scan(&dir, sweep, true)))
        }
        Some("module") => module(&dir, args.get(1).map(String::as_str), args.get(2).map(String::as_str)),
        Some("unpair") => match Config::load(&dir) {
            Some(c) => {
                tokens.forget(&c.library_id);
                let _ = std::fs::remove_file(dir.join("familiar.json"));
                Ok(format!("Forgot {}. Remove “{}” from the Hub's paired devices too.", c.library_name, c.name))
            }
            None => Ok("Not paired.".into()),
        },
        _ => Ok(HELP.into()),
    };
    match r {
        Ok(msg) => println!("{msg}"),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}

fn take_opt(args: &mut Vec<String>, flag: &str) -> Option<String> {
    let i = args.iter().position(|a| a == flag)?;
    args.remove(i);
    (i < args.len()).then(|| args.remove(i))
}

fn paired(dir: &std::path::Path, tokens: &Tokens) -> Result<(Config, String), String> {
    let c = Config::load(dir).ok_or("Not paired yet. Run `spoolbook-familiar pair <link>` first.")?;
    let t = tokens.get(&c.library_id).ok_or("The Hub token is missing from the keychain. Pair again.")?;
    Ok((c, t))
}

fn once(dir: &std::path::Path, tokens: &Tokens) -> Result<String, String> {
    let (mut c, t) = paired(dir, tokens)?;
    let report = gather(&c, dir);
    send(&mut c, &t, &report)?;
    c.save(dir)?;
    Ok(serde_json::to_string_pretty(&report).unwrap_or_default())
}

fn status(dir: &std::path::Path, tokens: &Tokens) -> Result<String, String> {
    let (c, t) = paired(dir, tokens)?;
    let report = gather(&c, dir);
    let _ = t;
    let mut out = format!("Paired with {} as “{}”\nHub: {}\nAbilities: {}\n", c.library_name, c.name, c.urls.join(", "), c.modules.names().join(", "));
    for s in &report.sensors {
        out.push_str(&format!("  {} ({}): {:?} °C, {:?} % RH\n", s.name, s.id, s.temperature_c, s.humidity_pct));
    }
    if let Some(p) = &report.printers {
        out.push_str(&format!("Printers on the network: {}\n", p.len()));
    }
    for n in &report.notes {
        out.push_str(&format!("  ! {n}\n"));
    }
    Ok(out)
}

fn module(dir: &std::path::Path, name: Option<&str>, on: Option<&str>) -> Result<String, String> {
    let mut c = Config::load(dir).ok_or("Not paired yet.")?;
    let on = match on {
        Some("on") => true,
        Some("off") => false,
        _ => return Err("Say on or off.".into()),
    };
    match name {
        Some("apple-home") => c.modules.apple_home = on,
        Some("network") => c.modules.network = on,
        Some("network-sweep") => {
            c.modules.network_sweep = on;
            if on {
                c.modules.network = true;
            }
        }
        _ => return Err("Known abilities: apple-home, network, network-sweep.".into()),
    }
    c.save(dir)?;
    Ok(format!("{} is {}.", name.unwrap_or_default(), if on { "on" } else { "off" }))
}

/// Reports forever. Errors are logged and retried; it never gives up, so it
/// picks up again when the Hub comes back.
fn run_loop(dir: &std::path::Path, tokens: &Tokens) -> Result<String, String> {
    let mut wait_s = 30u64;
    loop {
        match paired(dir, tokens) {
            Ok((mut c, t)) => {
                let report = gather(&c, dir);
                match send(&mut c, &t, &report) {
                    Ok(every) => {
                        let _ = c.save(dir);
                        eprintln!("{} reported {} sensor(s){}", now(), report.sensors.len(), if report.notes.is_empty() { String::new() } else { format!("; {}", report.notes.join("; ")) });
                        wait_s = every * 60;
                    }
                    Err(e) => {
                        eprintln!("{} {e}", now());
                        wait_s = (wait_s * 2).clamp(30, 600);
                    }
                }
            }
            Err(e) => {
                eprintln!("{} {e}", now());
                wait_s = 600;
            }
        }
        std::thread::sleep(Duration::from_secs(wait_s));
    }
}

fn show_scan(s: &spoolbook_discovery::Scan) -> String {
    let mut out = format!("Looked for {:.0} s, checked {} address(es) for printer ports.\n", s.seconds, s.checked);
    if s.finds.is_empty() {
        out.push_str("No printers found.\n");
    }
    for f in &s.finds {
        let what = [f.maker.as_deref(), f.model.as_deref(), f.model_code.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        out.push_str(&format!(
            "  {:<15} {:<17} {:<10} {}{}{}  [{}{}]\n",
            f.ip,
            f.mac.as_deref().unwrap_or("-"),
            f.kind,
            what,
            f.name.as_deref().map(|n| format!(" “{n}”")).unwrap_or_default(),
            f.serial.as_deref().map(|n| format!(" serial {n}")).unwrap_or_default(),
            f.how.join(", "),
            if f.sure { "" } else { "; a clue, not proof" },
        ));
    }
    for n in &s.notes {
        out.push_str(&format!("  ! {n}\n"));
    }
    out
}
