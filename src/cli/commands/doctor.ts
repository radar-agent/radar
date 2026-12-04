// `radar doctor [--fix]`: compare the database with git and the disk (src/onboarding/doctor.ts).
import { doctor } from "../../onboarding/doctor.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "doctor",
  help: `radar doctor [--fix]          compare the database with git and the disk; --fix prunes git's dead
                              worktree entries and repairs clean slots (never deletes a directory)`,
  context: { proc: "doctor", console: "info" },
  run: (c, a) => (doctor(c, bool(a, "fix"), (line) => process.stdout.write(line)) ? 1 : 0),
});
