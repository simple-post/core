/**
 * Unit tests for scheduler library code (lib/**). These cover pure logic and
 * database-free behavior; modules with side effects (Prisma, posting) are
 * mocked per test file.
 */
module.exports = {
  preset: "ts-jest",
  // Limit concurrent TypeScript transforms on shared development machines.
  maxWorkers: 2,
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  testMatch: ["<rootDir>/tests/**/*.test.ts"],
  setupFiles: ["<rootDir>/tests/setup.ts"],
  moduleNameMapper: {
    "\\.css$": "<rootDir>/tests/style-mock.cjs",
    "^@/(.*)$": "<rootDir>/$1",
    "^@simple-post/video-core$": "<rootDir>/../node_modules/@simple-post/video-core/dist/index.js",
    "^@simple-post/sdk$": "<rootDir>/../sdk/src/index.ts",
    "^@simple-post/sdk/validation$": "<rootDir>/../sdk/src/validation.ts",
    "^@simple-post/sdk/media-types$": "<rootDir>/../sdk/src/media-types.ts",
    "^@simple-post/sdk/image-fit$": "<rootDir>/../sdk/src/image-fit.ts",
    "^@simple-post/sdk/platform-names$": "<rootDir>/../sdk/src/platform-names.ts",
    "^@simple-post/sdk/analytics$": "<rootDir>/../sdk/src/analytics.ts",
  },
  transformIgnorePatterns: ["/node_modules/(?!@simple-post/video-core/)"],
  transform: {
    "/@simple-post/video-core/dist/.*\\.js$": ["ts-jest", { tsconfig: { allowJs: true, module: "commonjs" } }],
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: {
          module: "commonjs",
          moduleResolution: "node",
          target: "ES2022",
          jsx: "react-jsx",
          esModuleInterop: true,
        },
      },
    ],
  },
};
