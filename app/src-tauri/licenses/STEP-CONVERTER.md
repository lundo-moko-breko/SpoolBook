# SpoolBook's STEP converter

SpoolBook ships a small separate program, `spoolbook-step`, that turns STEP
files into meshes. It runs as its own process and is not linked into SpoolBook.

- It uses **Open CASCADE Technology (OCCT) 8.0.2**, © OPEN CASCADE SAS,
  licensed under the GNU LGPL version 2.1 with the Open CASCADE exception
  (`OCCT-LICENSE_LGPL_21.txt`, `OCCT-OCCT_LGPL_EXCEPTION.txt`).
  Source: https://github.com/Open-Cascade-SAS/OCCT/tree/V8_0_2
- It is built with **cadrum 0.9.3** (MIT licence), https://github.com/lzpel/cadrum
- The converter's own source is in SpoolBook's repository,
  `crates/spoolbook-step`. You may rebuild it, or replace it with your own
  build against a modified OCCT, by putting your program in its place.
