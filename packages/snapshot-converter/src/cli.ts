/**
 * npm run snapshot:convert -- --source <file or URL> --out <file.ndjson> [--scheme <URI>] [--lang fi,sv,en]
 *   [--format turtle|ntriples|rdfxml] [--entry <name in a zip>] [--license <text or URI>] [--attribution <text>] [--max-mb <n>] [--force]
 * --max-mb raises (or lowers) the cap on the dump's unpacked size, 512 MB by default (AGROVOC's N-Triples is 1.09 GB).
 * Exit 0 when written or unchanged (304), 1 on an error, 2 on bad arguments.
 */

import { parseArgs } from "node:util";
import { convert, FORMATS, type Format } from "./index.js";

const USAGE = "usage: snapshot:convert -- --source <file or URL> --out <file.ndjson> [--scheme <URI>] [--lang fi,sv,en] [--format turtle|ntriples|rdfxml] [--entry <name in a zip>] [--license <text>] [--attribution <text>] [--max-mb <n>] [--force]";

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        source: { type: "string" }, out: { type: "string" }, scheme: { type: "string" }, lang: { type: "string" },
        format: { type: "string" }, entry: { type: "string" }, license: { type: "string" }, attribution: { type: "string" }, "max-mb": { type: "string" }, force: { type: "boolean" }
      },
      strict: true
    }));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const maxMb = values["max-mb"] === undefined ? undefined : /^[1-9]\d{0,5}$/.test(values["max-mb"]) ? Number(values["max-mb"]) : NaN;
  if (!values.source || !values.out || (values.format && !FORMATS.includes(values.format as Format)) || Number.isNaN(maxMb)) {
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
      ...(values.format ? { format: values.format as Format } : {}),
      ...(values.entry !== undefined ? { entry: values.entry } : {}),
      ...(values.license ? { license: values.license } : {}),
      ...(values.attribution ? { attribution: values.attribution } : {}),
      ...(maxMb ? { maxBytes: maxMb * 1024 * 1024 } : {}),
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
