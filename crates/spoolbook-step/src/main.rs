//! spoolbook-step: turns a STEP file into an STL mesh with OpenCascade.
//!
//!   spoolbook-step <in.step> <out.stl> [tolerance]
//!   spoolbook-step --selftest <folder>
//!
//! The tolerance is how far the mesh may stray from the true surface, as a
//! fraction of each feature's size (default 0.004). Exit code 0 on success; on
//! failure, one line on stderr saying why. SpoolBook runs this as its own
//! process, so it can be stopped, and limits its time and memory. It opens only
//! the two files it is given.

use cadrum::{DVec3, Solid, Step, Tessellation};
use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::path::Path;
use std::process::ExitCode;

fn convert(input: &Path, output: &Path, tol: Option<f64>) -> Result<usize, String> {
    let mut reader = BufReader::new(File::open(input).map_err(|e| format!("couldn't open the STEP file: {e}"))?);
    let solids = Solid::read_step(&mut reader, Step::default()).map_err(|e| format!("couldn't read the STEP file: {e}"))?;
    if solids.is_empty() {
        return Err("the STEP file has no solid shapes to mesh".into());
    }
    let mut options = Tessellation::default();
    if let Some(t) = tol {
        options.deflection_linear = t;
    }
    let mesh = Solid::mesh(&solids, options).map_err(|e| format!("couldn't make a mesh: {e}"))?;
    let mut out = BufWriter::new(File::create(output).map_err(|e| format!("couldn't write the mesh: {e}"))?);
    mesh.write_stl(&mut out).map_err(|e| format!("couldn't write the mesh: {e}"))?;
    out.flush().map_err(|e| format!("couldn't write the mesh: {e}"))?;
    Ok(solids.len())
}

fn run(args: &[String]) -> Result<(), String> {
    match args {
        [flag, dir] if flag == "--selftest" => {
            let dir = Path::new(dir);
            let step = dir.join("selftest.step");
            let stl = dir.join("selftest.stl");
            let cube = Solid::cube(DVec3::ZERO, DVec3::new(20.0, 10.0, 5.0));
            let mut w = BufWriter::new(File::create(&step).map_err(|e| e.to_string())?);
            Solid::write_step([&cube], &mut w, Step::default()).map_err(|e| format!("couldn't write the test STEP: {e}"))?;
            w.flush().map_err(|e| e.to_string())?;
            drop(w);
            let n = convert(&step, &stl, None)?;
            let len = std::fs::metadata(&stl).map(|m| m.len()).unwrap_or(0);
            if len < 100 {
                return Err(format!("the test mesh is too small ({len} bytes)"));
            }
            println!("selftest ok: {n} solid(s), {len} bytes of STL");
            Ok(())
        }
        [input, output] => convert(Path::new(input), Path::new(output), None).map(|_| ()),
        [input, output, tol] => match tol.parse::<f64>() {
            Ok(t) if t > 0.0 && t <= 0.1 => convert(Path::new(input), Path::new(output), Some(t)).map(|_| ()),
            _ => Err("the tolerance must be a number between 0 and 0.1".into()),
        },
        _ => Err("usage: spoolbook-step <in.step> <out.stl> [tolerance]".into()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
