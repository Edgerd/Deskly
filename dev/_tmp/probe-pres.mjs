import { readFileSync } from "node:fs";
const xml = readFileSync("dev/_tmp/note/ppt/presentation.xml","utf8");
const m = xml.match(/<p:embeddedFontLst>[\s\S]*?<\/p:embeddedFontLst>/);
console.log(m ? m[0].replace(/></g,">\n<") : "none");
console.log("---- rels");
const rels = readFileSync("dev/_tmp/note/ppt/_rels/presentation.xml.rels","utf8");
console.log(rels.match(/<Relationship[^>]*font[^>]*>/g)?.join("\n"));
