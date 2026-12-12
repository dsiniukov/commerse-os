/// <reference types="node" />
// This file runs in Cypress's Node process, so it needs Node types for child_process.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { defineConfig } from "cypress";

const execFileAsync = promisify(execFile);

// Infrastructure tasks act only on an explicitly named, isolated Compose project.
// The Makefile and CI set COMMERSE_E2E_PROJECT (for example commerse-os-cypress).
const DEMO_PROJECT = "commerse-os";
// Only a commerse-os-<purpose> project qualifies, so a task can never touch the demo or
// an unrelated Compose project that happens to have a rabbitmq service.
const PROJECT_PATTERN = /^commerse-os-[a-z0-9][a-z0-9_-]*$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DOCKER_TIMEOUT_MS = 30_000;
const DOCKER_STOP_START_TIMEOUT_MS = 90_000;
const HEALTH_ATTEMPTS = 60;
const HEALTH_INTERVAL_MS = 1000;

/** Fails closed: every infrastructure task calls this first. */
function isolatedProject(): string {
  const project = process.env.COMMERSE_E2E_PROJECT;
  if (!project) {
    throw new Error(
      "COMMERSE_E2E_PROJECT is not set. Infrastructure tasks need an explicit isolated Compose project, for example commerse-os-cypress.",
    );
  }
  if (!PROJECT_PATTERN.test(project)) {
    throw new Error(
      `COMMERSE_E2E_PROJECT "${project}" is not an isolated commerse-os-<purpose> project name, for example commerse-os-cypress.`,
    );
  }
  if (project === DEMO_PROJECT) {
    throw new Error(`COMMERSE_E2E_PROJECT must not be the demo project "${DEMO_PROJECT}". Use an isolated project.`);
  }
  return project;
}

async function docker(args: string[], timeout = DOCKER_TIMEOUT_MS): Promise<string> {
  try {
    const { stdout } = await execFileAsync("docker", args, { timeout, maxBuffer: 1024 * 1024, encoding: "utf8" });
    return stdout.trim();
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`docker ${args[0]} failed: ${detail}`, { cause });
  }
}

/** Container ids for one Compose service of the project, excluding one-off `run` containers. */
async function serviceContainers(project: string, service: string, includeStopped: boolean): Promise<string[]> {
  const output = await docker([
    "ps",
    ...(includeStopped ? ["--all"] : []),
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.service=${service}`,
    "--filter",
    "label=com.docker.compose.oneoff=False",
    "--format",
    "{{.ID}}",
  ]);
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function exactlyOne(project: string, service: string, includeStopped: boolean): Promise<string> {
  const ids = await serviceContainers(project, service, includeStopped);
  if (ids.length !== 1) {
    const state = includeStopped ? "" : "running ";
    throw new Error(`Expected exactly one ${state}${service} container in Compose project "${project}", found ${ids.length}.`);
  }
  return ids[0];
}

/** The rabbitmq container of the isolated project, running or stopped. */
function brokerContainer(): Promise<string> {
  return exactlyOne(isolatedProject(), "rabbitmq", true);
}

async function publishedHostPorts(containerId: string): Promise<string[]> {
  const raw = await docker(["inspect", "--format", "{{json .NetworkSettings.Ports}}", containerId]);
  let ports: Record<string, Array<{ HostPort?: string }> | null>;
  try {
    ports = (JSON.parse(raw || "{}") ?? {}) as typeof ports;
  } catch (cause) {
    throw new Error(`Could not read the published ports of container ${containerId}.`, { cause });
  }
  return Object.values(ports).flatMap((bindings) => (bindings ?? []).map((binding) => binding.HostPort ?? ""));
}

function portOf(url: URL): string {
  if (url.port) {
    return url.port;
  }
  return url.protocol === "https:" ? "443" : "80";
}

/**
 * Proves the browser targets the isolated project: the spec's baseUrl matches the
 * resolved config, points at loopback, and is published by exactly one running
 * frontend container of that project, which also has exactly one rabbitmq container.
 */
async function verifyIsolatedStack(specBaseUrl: unknown, configBaseUrl: string | null) {
  const project = isolatedProject();
  if (typeof specBaseUrl !== "string" || !specBaseUrl || specBaseUrl !== configBaseUrl) {
    throw new Error(`The spec baseUrl (${String(specBaseUrl)}) does not match the resolved config (${String(configBaseUrl)}).`);
  }
  const url = new URL(specBaseUrl);
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`Browser tests target ${url.hostname}; the isolated stack must be on a loopback address.`);
  }
  const port = portOf(url);
  const frontend = await exactlyOne(project, "frontend", false);
  const hostPorts = await publishedHostPorts(frontend);
  if (!hostPorts.includes(port)) {
    throw new Error(
      `baseUrl port ${port} is not published by the frontend of Compose project "${project}" (publishes ${hostPorts.join(", ") || "nothing"}). Refusing to run against another stack.`,
    );
  }
  const broker = await exactlyOne(project, "rabbitmq", true);
  return { project, frontend, broker, port };
}

async function waitForBrokerHealthy(): Promise<null> {
  const id = await brokerContainer();
  let status = "unknown";
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
    status = await docker(["inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}", id]).catch(
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    );
    if (status === "healthy") {
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_INTERVAL_MS));
  }
  throw new Error(`The isolated RabbitMQ container did not become healthy after ${HEALTH_ATTEMPTS} checks. Last status: ${status}.`);
}

export default defineConfig({
  e2e: {
    baseUrl: "http://127.0.0.1:3000",
    specPattern: "cypress/e2e/**/*.cy.ts",
    supportFile: "cypress/support/e2e.ts",
    fixturesFolder: "cypress/fixtures",
    screenshotsFolder: "cypress/screenshots",
    videosFolder: "cypress/videos",
    downloadsFolder: "cypress/downloads",
    video: false,
    screenshotOnRunFailure: true,
    viewportWidth: 1280,
    viewportHeight: 800,
    defaultCommandTimeout: 8000,
    requestTimeout: 10000,
    responseTimeout: 15000,
    testIsolation: true,
    allowCypressEnv: false,
    chromeWebSecurity: true,
    retries: {
      runMode: 1,
      openMode: 0,
    },
    setupNodeEvents(on, config) {
      on("task", {
        "e2e:verifyIsolatedStack": (specBaseUrl: unknown) => verifyIsolatedStack(specBaseUrl, config.baseUrl),
        // Stopping or starting a container re-proves, in the same task, that the browser's
        // baseUrl is served by this isolated project.
        "e2e:stopBroker": async () => {
          const { broker } = await verifyIsolatedStack(config.baseUrl, config.baseUrl);
          await docker(["stop", broker], DOCKER_STOP_START_TIMEOUT_MS);
          return null;
        },
        "e2e:startBroker": async () => {
          const { broker } = await verifyIsolatedStack(config.baseUrl, config.baseUrl);
          await docker(["start", broker], DOCKER_STOP_START_TIMEOUT_MS);
          return null;
        },
        "e2e:waitForBrokerHealthy": () => waitForBrokerHealthy(),
      });
      return config;
    },
  },
});
