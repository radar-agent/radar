### Fixed

- The check that a change stays inside its plan reads the plan's file list however it's written: the paths on a `Files:` line, or every item of a list under a `Files` heading, with a qualifier on the heading (`Files (one per line):`) or a note beside a path left out. A qualified heading's words were read as the file list, and a list under a bare `Files:` lost all but its first item, so work inside its plan was sent back as out of scope. A `Files` heading with no paths under it checks nothing.
