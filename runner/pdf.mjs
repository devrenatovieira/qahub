import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const [, , input, output] = process.argv;
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const page = await browser.newPage({ colorScheme: "light", javaScriptEnabled: false });
await page.goto(pathToFileURL(input).href);
await page.pdf({ path: output, format: "A4", printBackground: true, margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } });
await browser.close();
