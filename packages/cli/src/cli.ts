/** Command dispatch for the `quiesco` binary (requirements.md §6.12). */

import { buildCommand } from './commands/build.js';
import { devicesCommand } from './commands/devices.js';
import { doctorCommand } from './commands/doctor.js';
import { initCommand } from './commands/init.js';
import { listCommand } from './commands/list.js';
import { testCommand } from './commands/test.js';
import { treeCommand } from './commands/tree.js';
import { uiCommand } from './commands/ui.js';
import type { CliContext } from './context.js';
import { defaultContext } from './context.js';

export const HELP = `Usage: quiesco <command> [options]

Commands:
  init     Set Quiesco up in this Expo or React Native project (dependencies, Metro, entry, config, a first test)
             --platforms ios,android,web   --runner vitest|jest|cucumber (asked when not given; default vitest)
             --packages <dir> (install from tarballs)   --skip-install
             --app-dir <dir>: the app, when the tests go in this directory and the app is elsewhere (appDir in quiesco.config)
             --upgrade: bring a project set up by an older version to this one (packages, config, files)
               --dry-run (list the changes only)   --app-dir <dir> (the app, when the tests are elsewhere)
  build    Build the app for e2e tests (prebuild + xcodebuild / gradle) into apps.<platform>.binaryPath
             ios|android   --force (also when the native inputs did not change)
             --clean (Expo: delete and generate ios/ / android/ again; without Expo: delete the build output)   --app-dir <dir>
  test     Run the tests with the project's runner (or --runner vitest|jest|cucumber); other arguments go to the runner unchanged
             --platform ios|android|web   --workers N (N devices in parallel)   (quiesco test --help for more)
  ui       Open the test UI: run tests from the browser and watch them live (needs @quiesco/ui)
             --platform ios|android|web   --runner …   --port N   --no-open
  list     List the tests the runner would run, without running them
             --runner cucumber|jest|vitest   --json
  doctor   Check the tools and the project setup
             --platform ios|android|web   --app-dir <dir> (the app, when the tests are elsewhere; or appDir in quiesco.config)
  tree     Print the element tree of the running app (to find testIDs)
             --launch (boot the device and launch the app first)   --json   --timeout <ms>   --platform …
  devices  List the simulators / AVDs Quiesco created for parallel workers
             --prune (shut them down and delete them)

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

export async function main(argv: readonly string[], ctx: CliContext = defaultContext()): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case 'init':
        return await initCommand(args, ctx);
      case 'build':
        return await buildCommand(args, ctx);
      case 'test':
        return await testCommand(args, ctx);
      case 'ui':
        return await uiCommand(args, ctx);
      case 'list':
        return await listCommand(args, ctx);
      case 'doctor':
        return await doctorCommand(args, ctx);
      case 'tree':
        return await treeCommand(args, ctx);
      case 'devices':
        return await devicesCommand(args, ctx);
      case '-v':
      case '--version':
        ctx.out(ctx.version);
        return 0;
      case undefined:
      case '-h':
      case '--help':
      case 'help':
        ctx.out(HELP);
        return 0;
      default:
        ctx.err(`quiesco: unknown command "${command}"\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    ctx.err(`quiesco ${command}: ${(e as Error).message}`);
    return 1;
  }
}
