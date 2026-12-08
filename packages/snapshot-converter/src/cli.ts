/**
 * npm run snapshot:convert -- --source <file or URL> --out <file.ndjson> [--scheme <URI>] [--lang fi,sv,en]
 *   [--format turtle|ntriples] [--license <text or URI>] [--attribution <text>] [--force]
 * Exit 0 when written or unchanged (304), 1 on an error, 2 on bad arguments.
 */

import { parseArgs } from "node:util";
import { convert } from "./index.js";

const USAGE = "usage: snapshot:convert -- --source <file or URL> --out <file.ndjson> [--scheme <URI>] [--lang fi,sv,en] [--format turtle|ntriples] [--license <text>] [--attribution <text>] [--force]";

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        source: { type: "string" }, out: { type: "string" }, scheme: { type: "string" }, lang: { type: "string" },
        format: { type: "string" }, license: { type: "string" }, attribution: { type: "string" }, force: { type: "boolean" }
      },
      strict: true
    }));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  if (!values.source || !values.out || (values.format && values.format !== "turtle" && values.format !== "ntriples")) {
    console.error(USAGE);
    return 2;
  }
  const started = Date.now();
  try {
    const r = await convert({
      source: values.source,
      out: values.out,
      ...(values.scheme ? { scheme: values.scheme } : {}),
      ...(values.lang ? { languages: values.lang.split(",").map((l) => l.trim()).filter(Boolean) } : {}),
      ...(values.format ? { format: values.format as "turtle" | "ntriples" } : {}),
      ...(values.license ? { license: values.license } : {}),
      ...(values.attribution ? { attribution: values.attribution } : {}),
      force: values.force === true
    });
    if (!r.changed) {
      console.log("unchanged (304): nothing written");
      return 0;
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`wrote ${values.out}: ${JSON.stringify(r.meta.counts)} in ${seconds} s; peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
    if (!r.meta.scheme?.license.length && !r.meta.license) console.warn("warning: the data names no licence; give --license before publishing the file");
    const c = r.result.counts;
    if (c.outsideScheme > c.concepts) console.warn("warning: most concepts are outside the scheme (do they lack skos:inScheme?); check --scheme");
    return 0;
  } catch (e) {
    console.error(`error: ${(e as Error).message}`);
    return 1;
  }
}

process.exitCode = await main();
