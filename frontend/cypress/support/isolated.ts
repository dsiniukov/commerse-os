// Browser-side wrappers for the Node tasks in cypress.config.ts. The tasks read the
// isolated Compose project from COMMERSE_E2E_PROJECT and fail closed without it.

const TASK_TIMEOUT_MS = 120_000;

/** Refuses to continue unless baseUrl is served by the isolated project's frontend. */
export function assertIsolatedStack() {
  cy.task("e2e:verifyIsolatedStack", Cypress.config("baseUrl"), { timeout: 60_000 }).then((stack) => {
    cy.log(`isolated stack: ${JSON.stringify(stack)}`);
  });
}

export function stopBroker() {
  return cy.task("e2e:stopBroker", null, { timeout: TASK_TIMEOUT_MS });
}

export function startBroker() {
  return cy.task("e2e:startBroker", null, { timeout: TASK_TIMEOUT_MS });
}

export function waitForBrokerHealthy() {
  return cy.task("e2e:waitForBrokerHealthy", null, { timeout: TASK_TIMEOUT_MS });
}
