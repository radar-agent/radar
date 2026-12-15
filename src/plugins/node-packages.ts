// Loaded with `node --import` in a plugin's commands (NODE_OPTIONS, set by pluginEnv) when the plugin has Node packages
// in its data folder: an `import` of a package that resolves nowhere else resolves from NODE_PATH, as `require` already
// does. A plugin's scripts live in its own folder and its packages in its data folder, so without this an ES module
// couldn't import them.
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const modules = process.env.NODE_PATH;
const bare = (s: string) => !/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(s);

if (modules)
  registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (e) {
        if (!bare(specifier) || (e as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw e;
        return next(specifier, { ...context, parentURL: pathToFileURL(join(modules, "..", "package.json")).href });
      }
    },
  });
