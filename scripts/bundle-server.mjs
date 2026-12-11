// AulaChat: precompila el servidor a un solo archivo JavaScript para arrancarlo
// directamente con Node (sin tsx ni npm). El juego es el mismo; solo gasta
// bastante menos memoria (~280 MB en vez de ~520 MB), para caber en Render gratis.
import { build } from "esbuild";
import { readFileSync } from "fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
// Las dependencias normales se cargan de node_modules; los paquetes del propio
// proyecto (@openfront/*) se meten dentro del archivo.
const external = Object.keys(pkg.dependencies ?? {})
  .filter((n) => !n.startsWith("@openfront"))
  .flatMap((n) => [n, `${n}/*`]);

await build({
  entryPoints: ["src/server/Server.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external,
  // Mismo directorio que Server.ts: el código busca sus archivos con rutas relativas
  outfile: "src/server/Server.bundle.mjs",
  logLevel: "warning",
});
console.log("Servidor precompilado en src/server/Server.bundle.mjs");
