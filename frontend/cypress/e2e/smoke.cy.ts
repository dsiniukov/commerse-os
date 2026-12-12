describe("application smoke", () => {
  it("loads the shell and the seeded catalog through the same origin", () => {
    cy.visit("/");
    cy.get("[data-cy=app-shell]").should("be.visible");
    cy.contains("commerse-os").should("be.visible");
    cy.get("[data-cy=page-title]").should("contain", "Overview");

    cy.request("/health/ready").then((response) => {
      expect(response.status).to.eq(200);
      expect(response.body.postgres).to.eq("ok");
    });

    // Read-only against the user's demo, whose stock changes as orders are placed:
    // assert the shape and internal consistency of the seeded product, not a fixed count.
    cy.request("/api/v1/products?search=LMP-HARBOR-005").then((response) => {
      expect(response.status).to.eq(200);
      expect(response.body.total).to.eq(1);
      const harbor = response.body.items[0] as {
        sku: string;
        price: string;
        stock_quantity: number;
        stock_status: string;
        is_active: boolean;
      };
      expect(harbor.sku).to.eq("LMP-HARBOR-005");
      expect(harbor.is_active).to.eq(true);
      expect(harbor.price).to.match(/^\d+\.\d{2}$/);
      expect(Number.isInteger(harbor.stock_quantity), "stock_quantity is an integer").to.eq(true);
      expect(harbor.stock_quantity).to.be.at.least(0);
      const expectedStatus =
        harbor.stock_quantity === 0 ? "out_of_stock" : harbor.stock_quantity <= 5 ? "low_stock" : "in_stock";
      expect(harbor.stock_status).to.eq(expectedStatus);
    });
  });
});
