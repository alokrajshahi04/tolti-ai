import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

async function availablePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const root = path.dirname(fileURLToPath(import.meta.url));
const port = await availablePort();
const origin = "http://127.0.0.1:" + port;
const service = spawn(
  process.env.TOLTI_PREVIEW_PYTHON || "python3",
  ["-m", "app.local_preview", "--port", String(port)],
  {
    cwd: path.resolve(root, "../../backend"),
    stdio: ["ignore", "inherit", "inherit"],
  },
);
const stopped = new Promise((resolve) => {
  service.once("exit", resolve);
  service.once("error", resolve);
});
let browser;
try {
  const deadline = Date.now() + 10000;
  let ready = false;
  while (!ready && service.exitCode === null && Date.now() < deadline) {
    try {
      ready = (await fetch(origin)).ok;
    } catch {
      /* wait for loopback */
    }
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Loopback preview did not start");
  assert.equal((await fetch(origin + "/api/v1/providers/health")).status, 404);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {}),
    args: ["--no-sandbox"],
  });
  const errors = [];
  const outbound = [];
  async function visitor(width) {
    const context = await browser.newContext({
      viewport: { width, height: 840 },
    });
    await context.route("**/*", (route) => {
      if (
        route
          .request()
          .url()
          .startsWith(origin + "/")
      )
        return route.continue();
      outbound.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    return page;
  }
  async function privateSession(page, name) {
    await page.getByLabel("Fictional display name").fill(name);
    await page.getByRole("button", { name: "Start local session" }).click();
    await page.getByRole("heading", { name: "Rooms for " + name }).waitFor();
    assert.equal(
      await page.evaluate(() => document.cookie.includes("tolti_session")),
      false,
    );
  }
  const host = await visitor(1280);
  const guest = await visitor(320);
  await privateSession(host, "Fictional host");
  await privateSession(guest, "Fictional guest");
  await host.getByLabel("New room name").fill('Two-browser "rehearsal"');
  await host.getByRole("button", { name: "Create room", exact: true }).click();
  await host.getByText("Connected", { exact: true }).waitFor();
  await host.getByText("#1 · Room created", { exact: true }).waitFor();
  const roomURL = host.url();
  await guest.goto(roomURL);
  await guest
    .getByText("That invite or room is unavailable for this session.", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await guest.getByText("#1 · Room created", { exact: true }).count(),
    0,
  );
  await host
    .getByRole("button", { name: "Create invite", exact: true })
    .click();
  const code = await host.getByLabel("New invite code").inputValue();
  assert.match(code, /^[a-f0-9]{64}$/);
  await host.getByRole("button", { name: "Pause updates" }).click();
  await host.getByText("Updates paused", { exact: true }).waitFor();
  await guest.getByLabel("Invite code", { exact: true }).fill(code);
  await guest.getByRole("button", { name: "Join room", exact: true }).click();
  await guest.getByText("Connected", { exact: true }).waitFor();
  await guest.getByText("#2 · Member joined", { exact: true }).waitFor();
  assert.equal(
    await guest.getByRole("button", { name: "Create invite" }).count(),
    0,
  );
  assert.equal(
    await host.getByText("#2 · Member joined", { exact: true }).count(),
    0,
  );
  await host.getByRole("button", { name: "Reconnect", exact: true }).click();
  await host.getByText("Connected", { exact: true }).waitFor();
  await host.getByText("#2 · Member joined", { exact: true }).waitFor();
  assert.equal(
    await host
      .getByRole("list", { name: "Room event feed" })
      .getByRole("listitem")
      .count(),
    2,
  );
  assert.equal(
    await guest.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await guest.reload();
  await guest.getByText("Connected", { exact: true }).waitFor();
  await guest.getByText("#2 · Member joined", { exact: true }).waitFor();
  await guest.getByRole("button", { name: "End local session" }).click();
  await guest.getByRole("button", { name: "Start local session" }).waitFor();
  assert.equal(
    await guest.getByText("#2 · Member joined", { exact: true }).count(),
    0,
  );
  await privateSession(guest, "Second fictional guest");
  await guest.getByLabel("Invite code", { exact: true }).fill(code);
  await guest.getByRole("button", { name: "Join room", exact: true }).click();
  await guest
    .getByRole("alert")
    .getByText("That invite or room is unavailable for this session.")
    .waitFor();
  assert.deepEqual(outbound, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS real loopback room with two separate browser profiles: isolation, create, single-use invite, pause/replay, reload, sign-out.",
  );
} finally {
  if (browser) await browser.close();
  if (service.exitCode === null) service.kill();
  await stopped;
}
