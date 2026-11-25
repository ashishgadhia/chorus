import { describe, it, expect } from "vitest";
import { findSecretShape } from "../src/domain/secrets-screen.js";

describe("the secret screen", () => {
  it("refuses the shapes secrets take", () => {
    expect(findSecretShape("use mongodb+srv://chorus:hunter22@cluster0.x.mongodb.net/chorus")).toBe("a MongoDB connection string");
    expect(findSecretShape("key sk-ant-api03-" + "a".repeat(40))).toBe("an Anthropic key");
    expect(findSecretShape("AKIAIOSFODNN7EXAMPLE is the id")).toBe("an AWS access key");
    expect(findSecretShape("ghp_" + "x".repeat(36))).toBe("a GitHub token");
    expect(findSecretShape("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop")).toBeTruthy();
    expect(findSecretShape("-----BEGIN PRIVATE KEY-----")).toBe("a private key block");
    expect(findSecretShape("password = SuperSecret99!")).toBe("a password assignment");
    expect(findSecretShape("my token is ch_" + "k".repeat(43))).toBe("a Chorus token");
  });
  it("lets ordinary engineering talk through", () => {
    for (const t of [
      "The secret is in Secret Manager under chorus-mongodb-uri; read it by name.",
      "Rotate the SendGrid key before launch (the name is SENDGRID_EMAIL).",
      "Commit 3989717 removed the dates from the ledger.",
      "See https://github.com/AI-Tech-Solutions-PS/mobilityOS/pull/12 for the diff.",
      "The token field on the agent record is a hash, never the value.",
      "password: see the vault",
    ]) expect(findSecretShape(t), t).toBeNull();
  });
});
