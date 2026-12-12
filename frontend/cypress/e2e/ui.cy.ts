import { assertIsolatedStack, startBroker, stopBroker, waitForBrokerHealthy } from "../support/isolated";

function uniqueSku(label: string) {
  return `UI-${label}-${Date.now()}-${Cypress._.random(1000, 9999)}`;
}

function createProduct(sku: string, price: string, stock: number) {
  return cy
    .request("POST", "/api/v1/products", {
      sku,
      name: sku,
      category: "Cypress",
      price,
      stock_quantity: stock,
    })
    .its("body");
}

function addLine(sku: string, quantity: string) {
  cy.get("[data-cy=order-product-picker]").clear().type(sku);
  cy.contains("button", sku).click();
  cy.get("[data-cy=order-quantity]").last().clear().type(quantity);
}

describe("operations workspace", () => {
  before(() => {
    assertIsolatedStack();
  });

  it("creates, edits, adjusts, and archives a product", () => {
    const sku = uniqueSku("LAMP");
    cy.visit("/products");
    cy.get("[data-cy=product-add]").click();
    cy.get("[data-cy=product-sku]").type(sku);
    cy.get("[data-cy=product-name]").type("Cypress Desk Lamp");
    cy.contains("label", "Category").find("input").type("Lighting");
    cy.contains("label", "Price").find("input").type("18.50");
    cy.contains("label", "Opening stock").find("input").clear().type("4");
    cy.get("[data-cy=product-save]").click();
    cy.get("[data-cy=product-search]").clear().type(sku);
    cy.contains("tr", sku).should("be.visible");
    cy.contains("tr", sku).contains("button", "Edit").click();
    cy.get("[data-cy=product-name]").clear().type("Cypress Desk Lamp Updated");
    cy.get("[data-cy=product-save]").click();
    cy.contains("tr", sku).should("contain", "Cypress Desk Lamp Updated");
    cy.contains("tr", sku).find("[data-cy=product-stock-adjust]").click();
    cy.contains("label", "Quantity change").find("input").clear().type("2");
    cy.contains("button", "Save adjustment").click();
    cy.contains("tr", sku).find("[data-cy=product-stock]").should("have.text", "6");
    cy.contains("tr", sku).find("[data-cy=inventory-history]").click();
    cy.contains("manual_adjustment").should("be.visible");
    cy.contains("button", "Close history").click();
    cy.contains("tr", sku).contains("button", "Archive").click();
    cy.contains("button", `Archive ${sku}`).click();
    cy.contains("label", "Archived").click();
    cy.contains(sku).should("be.visible");
    cy.request(`/api/v1/products?search=${sku}&include_archived=true`).then((response) => {
      expect(response.body.items[0].stock_quantity).to.eq(6);
      expect(response.body.items[0].is_active).to.eq(false);
    });
  });

  it("confirms a multi-item order and deducts stock once", () => {
    const lamp = uniqueSku("ORDER");
    const cord = uniqueSku("CORD");
    createProduct(lamp, "10.00", 8);
    createProduct(cord, "5.50", 4);
    cy.visit("/orders/new");
    cy.get("[data-cy=order-customer]").type("Harbor Studio");
    addLine(lamp, "2");
    addLine(cord, "1");
    cy.get("[data-cy=estimated-total]").should("contain", "$25.50");
    cy.get("[data-cy=order-submit]").click();
    cy.get("[data-cy=order-status]", { timeout: 20000 }).should("contain", "Confirmed");
    cy.get("[data-cy=authoritative-total]").should("contain", "$25.50");
    cy.get("[data-cy=dispatch-status]").should("contain", "Broker accepted");
    cy.request(`/api/v1/products?search=${lamp}`).its("body.items.0.stock_quantity").should("eq", 6);
    cy.request(`/api/v1/products?search=${cord}`).its("body.items.0.stock_quantity").should("eq", 3);
    cy.request(`/api/v1/products?search=${lamp}`)
      .its("body.items.0.id")
      .then((productId) => {
        cy.request(`/api/v1/products/${productId}/inventory-movements`).then((movements) => {
          const deductions = movements.body.items.filter(
            (item: { quantity_delta: number }) => item.quantity_delta < 0,
          );
          expect(deductions).to.have.length(1);
          expect(deductions[0].quantity_delta).to.eq(-2);
        });
      });
  });

  it("rejects an order that exceeds stock without deducting", () => {
    const sku = uniqueSku("SHORT");
    createProduct(sku, "9.00", 1);
    cy.visit("/orders/new");
    cy.get("[data-cy=order-customer]").type("Short Stock");
    addLine(sku, "5");
    cy.get("[data-cy=order-submit]").click();
    cy.get("[data-cy=order-status]", { timeout: 20000 }).should("contain", "Rejected");
    cy.get("[data-cy=order-rejection-reason]").should("be.visible");
    cy.request(`/api/v1/products?search=${sku}`).its("body.items.0.stock_quantity").should("eq", 1);
  });

  it("retries an ambiguous create with the original key", () => {
    const sku = uniqueSku("AMBIG");
    createProduct(sku, "12.00", 5);
    let dropped = false;
    const bodies: unknown[] = [];
    cy.intercept("POST", "/api/v1/orders", (request) => {
      bodies.push(request.body);
      request.continue((response) => {
        if (!dropped) {
          dropped = true;
          // Hold the lost response so the in-flight state can be observed first.
          response.setDelay(1500);
          response.send({
            statusCode: 502,
            body: { code: "bad_gateway", message: "The response was lost after the server accepted the order." },
          });
        }
      });
    }).as("createOrder");
    cy.visit("/orders/new");
    cy.get("[data-cy=order-customer]").type("Retry Buyer");
    addLine(sku, "2");
    cy.get("[data-cy=order-submit]").click();
    // While the request is in flight the page must not claim an unresolved outcome.
    cy.get("[data-cy=order-submit]").should("contain", "Submitting");
    cy.get("[data-cy=order-submission-ambiguous]").should("not.exist");
    cy.wait("@createOrder").its("response.statusCode").should("eq", 502);
    cy.get("[data-cy=order-submission-ambiguous]").should("be.visible");
    cy.get("[data-cy=order-submission-retry]").should("be.visible").click();
    cy.get("[data-cy=order-status]", { timeout: 20000 }).should("contain", "Confirmed");
    // The retry resent the same logical order: same idempotency key, same payload.
    cy.wrap(bodies).should("have.length", 2);
    cy.then(() => {
      const [first, second] = bodies as Array<{ idempotency_key: string }>;
      expect(first.idempotency_key).to.match(/^[0-9a-f-]{36}$/);
      expect(second).to.deep.equal(first);
    });
    cy.request(`/api/v1/products?search=${sku}`).then((found) => {
      expect(found.body.items[0].stock_quantity).to.eq(3);
      const productId = found.body.items[0].id as string;
      cy.request(`/api/v1/products/${productId}/inventory-movements`).then((movements) => {
        const deductions = movements.body.items.filter(
          (item: { quantity_delta: number }) => item.quantity_delta < 0,
        );
        expect(deductions).to.have.length(1);
      });
    });
  });

  it("shows a created product in the dashboard after refresh", () => {
    cy.visit("/");
    cy.contains("[data-cy=dashboard-kpi]", "Active products")
      .invoke("text")
      .then((text) => {
        const count = (value: string) => Number(value.match(/([\d,]+)/)?.[1].replace(/,/g, ""));
        const before = count(text);
        const sku = uniqueSku("DASH");
        cy.request("POST", "/api/v1/products", {
          sku,
          name: sku,
          category: "Cypress",
          price: "3.00",
          stock_quantity: 2,
        });
        cy.get("[data-cy=dashboard-refresh]").click();
        cy.contains("[data-cy=dashboard-kpi]", "Active products").should(($kpi) => {
          expect(count($kpi.text())).to.eq(before + 1);
        });
      });
  });
});

describe("dispatch recovery", () => {
  before(() => {
    assertIsolatedStack();
  });

  afterEach(() => {
    // Leave the isolated broker running even if the test failed after stopping it.
    startBroker();
  });

  it("keeps the order and retries dispatch after the isolated broker returns", () => {
    const sku = uniqueSku("RETRY");
    createProduct(sku, "8.00", 4);
    stopBroker();
    cy.visit("/orders/new");
    cy.get("[data-cy=order-customer]").type("Broker Down");
    addLine(sku, "1");
    cy.get("[data-cy=order-submit]").click();
    cy.get("[data-cy=dispatch-status]", { timeout: 20000 }).should("contain", "Dispatch failed");
    cy.get("[data-cy=order-status]").should("contain", "Pending");
    cy.get("[data-cy=dispatch-recovery]").should("contain", "The original order remains saved");
    startBroker();
    waitForBrokerHealthy();
    cy.get("[data-cy=order-redispatch]").click();
    cy.contains("[data-cy=toast]", "Redispatch queued").should("have.attr", "data-tone", "success");
    cy.get("[data-cy=order-status]", { timeout: 30000 }).should("contain", "Confirmed");
    cy.get("[data-cy=dispatch-recovery]").should("not.exist");
    cy.get("[data-cy=order-redispatch]").should("not.exist");
    cy.request(`/api/v1/products?search=${sku}`).its("body.items.0.stock_quantity").should("eq", 3);
  });
});
