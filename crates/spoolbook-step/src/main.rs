//! spoolbook-step: turns a STEP file into an STL mesh with OpenCascade.
//!
//!   spoolbook-step <in.step> <out.stl> [tolerance-mm]
//!   spoolbook-step --selftest <folder>
//!
//! Exit code 0 on success; on failure, one line on stderr saying why.
//! SpoolBook runs this as its own process, so it can be stopped, and limits
//! its time and memory. It opens only the two files it is given.

use opencascade::primitives::Shape;
use std::path::Path;
use std::process::ExitCode;

/// How far the mesh may stray from the true surface, in mm.
const DEFAULT_TOLERANCE: f64 = 0.01;

fn convert(input: &Path, output: &Path, tol: f64) -> Result<(), String> {
    let shape = Shape::read_step(input).map_err(|e| format!("couldn't read the STEP file: {e}"))?;
    shape.write_stl_with_tolerance(output, tol).map_err(|e| format!("couldn't make a mesh: {e}"))?;
    let len = std::fs::metadata(output).map(|m| m.len()).unwrap_or(0);
    if len < 100 {
        return Err("the STEP file has no solid shapes to mesh".into());
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.as_slice() {
        [flag, dir] if flag == "--selftest" => {
            let dir = Path::new(dir);
            let step = dir.join("selftest.step");
            let stl = dir.join("selftest.stl");
            Shape::box_with_dimensions(20.0, 10.0, 5.0)
                .write_step(&step)
                .map_err(|e| format!("couldn't write the test STEP: {e}"))
                .and_then(|_| convert(&step, &stl, DEFAULT_TOLERANCE))
        }
        [input, output] => convert(Path::new(input), Path::new(output), DEFAULT_TOLERANCE),
        [input, output, tol] => match tol.parse::<f64>() {
            Ok(t) if t > 0.0 && t <= 1.0 => convert(Path::new(input), Path::new(output), t),
            _ => Err("the tolerance must be a number of mm between 0 and 1".into()),
        },
        _ => Err("usage: spoolbook-step <in.step> <out.stl> [tolerance-mm]".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
