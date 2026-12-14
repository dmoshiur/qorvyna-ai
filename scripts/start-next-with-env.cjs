// Windows production launcher. Load the repository's .env files before the
// Next CLI starts so scheduled-task launches receive the same server settings
// as a direct interactive launch.
const { loadEnvConfig } = require("@next/env");

const repoRoot = process.cwd();
loadEnvConfig(repoRoot, true);

const nextCli = require.resolve("next/dist/bin/next");
process.argv[1] = nextCli;
require(nextCli);
