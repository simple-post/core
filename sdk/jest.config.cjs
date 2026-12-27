module.exports = {
  preset: "ts-jest",
  // Limit concurrent TypeScript transforms on shared development machines.
  maxWorkers: 2,
  testEnvironment: "node",
  roots: ["<rootDir>/src", "<rootDir>/tests"],
  testMatch: ["**/*.test.ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.tests.json" }],
  },
  setupFilesAfterEnv: ["<rootDir>/tests/setup.ts"],
};
