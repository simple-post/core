module.exports = {
  preset: "ts-jest",
  // Limit concurrent TypeScript transforms on shared development machines.
  maxWorkers: 2,
  testEnvironment: "node",
  roots: ["<rootDir>/sdk/src", "<rootDir>/sdk/tests"],
  testMatch: ["**/__tests__/**/*.test.ts", "<rootDir>/sdk/tests/**/*.test.ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/sdk/tsconfig.tests.json" }],
  },
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
  collectCoverageFrom: ["sdk/src/**/*.ts", "!sdk/src/**/*.d.ts"],
  setupFilesAfterEnv: ["<rootDir>/sdk/tests/setup.ts"],
};
