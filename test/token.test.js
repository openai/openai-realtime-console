import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";

// Run the real Express/Vite server with only its upstream fetch mocked.
const mockedServer = `
// Preloaded in the server subprocess so tests never contact the OpenAI API.
const responses = JSON.parse(process.env.MOCK_TOKEN_RESPONSES);

globalThis.fetch = async (url, options) => {
  if (
    url !== "https://api.openai.com/v1/realtime/client_secrets" ||
    options?.method !== "POST"
  ) {
    throw new Error("Unexpected outbound request in token route test");
  }

  const response = responses.shift();
  if (!response) {
    throw new Error("Unexpected additional token request");
  }
  if (response.transportError) {
    throw new Error("Synthetic upstream connection failure");
  }

  return new Response(response.rawBody ?? JSON.stringify(response.body), {
    status: response.status,
    headers: { "Content-Type": "application/json" },
  });
};

await import("./server.js");
`;

async function availablePort() {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  reservation.close();
  await once(reservation, "close");
  return port;
}

function waitForServer(child, port) {
  const ready = `Express server running on *:${port}`;
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(
      () => reject(new Error(`Server did not start: ${stdout}\n${stderr}`)),
      15_000,
    );
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes(ready)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited with ${code}: ${stdout}\n${stderr}`));
    });
  });
}

test("GET /token preserves upstream JSON and reports errors as HTTP failures", { timeout: 30_000 }, async (t) => {
  const cases = [
    {
      name: "success",
      upstream: { status: 200, body: { value: "synthetic-secret" } },
      expectedStatus: 200,
      expectedBody: { value: "synthetic-secret" },
    },
    {
      name: "other successful status",
      upstream: { status: 201, body: { value: "synthetic-secret" } },
      expectedStatus: 200,
      expectedBody: { value: "synthetic-secret" },
    },
    ...[400, 401, 429, 503].map((status) => ({
      name: `upstream HTTP ${status}`,
      upstream: {
        status,
        body: { error: { message: `Synthetic upstream error ${status}` } },
      },
      expectedStatus: status,
      expectedBody: { error: { message: `Synthetic upstream error ${status}` } },
    })),
    {
      name: "transport failure",
      upstream: { transportError: true },
      expectedStatus: 500,
      expectedBody: { error: "Failed to generate token" },
    },
    {
      name: "invalid JSON response",
      upstream: { status: 502, rawBody: "invalid JSON" },
      expectedStatus: 500,
      expectedBody: { error: "Failed to generate token" },
    },
  ];

  const port = await availablePort();
  const env = {
    PORT: String(port),
    OPENAI_API_KEY: "synthetic-test-key",
    MOCK_TOKEN_RESPONSES: JSON.stringify(cases.map(({ upstream }) => upstream)),
  };
  // Allow the application and its build tools to find their executables and
  // temporary directories without inheriting credentials or proxy settings.
  const inherited = [
    "PATH", "Path", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "SystemRoot",
  ];
  for (const name of inherited) {
    if (process.env[name] !== undefined) {
      env[name] = process.env[name];
    }
  }

  const server = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      mockedServer,
    ],
    { cwd: new URL("..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] },
  );
  t.after(async () => {
    if (server.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  });

  await waitForServer(server, port);
  for (const { name, expectedStatus, expectedBody } of cases) {
    await t.test(name, async () => {
      const response = await fetch(`http://127.0.0.1:${port}/token`, {
        signal: AbortSignal.timeout(5_000),
      });
      const body = await response.json();
      assert.deepEqual(body, expectedBody);
      assert.equal(response.status, expectedStatus);
    });
  }
});
