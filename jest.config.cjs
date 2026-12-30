module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/sdk', '<rootDir>/scripts', '<rootDir>/ui'],
  testMatch: ['**/*.test.ts'],
  // The ui/ tests import through the same `@/` alias that ui/tsconfig.json and
  // ui/jest.config.js define. Without it here, running the suite from the repo
  // root (which is what `npm test` and therefore the SDK CI job do) fails every
  // ui test with "Cannot find module '@/lib/...'".
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/ui/src/$1',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { isolatedModules: true }]
  }
};
