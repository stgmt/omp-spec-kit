/**
 * Side-effect loader for the test scripts: point every user-config lookup at a
 * fresh temporary home, so a developer's real omp-spec-kit/config.json cannot
 * change a test verdict (the 4.0.3 setup-warning test failed exactly that way
 * on a machine with a tokenplan binding).
 *
 * Imported with `node --import` before the test modules load, so constants
 * derived from `homedir()` at module load see the temporary home too.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const home = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = path.join(home, "appdata");
process.env.XDG_CONFIG_HOME = path.join(home, "config");
