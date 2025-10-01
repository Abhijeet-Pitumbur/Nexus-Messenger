module.exports = {
    testPathIgnorePatterns: ['/node_modules/', '/dist/'],
    projects: [
        {
            displayName: 'server',
            preset: 'ts-jest',
            testEnvironment: 'node',
            roots: ['<rootDir>/server'],
            testMatch: ['**/*.test.ts'],
            transform: {
                '^.+\\.ts$': ['ts-jest', { tsconfig: 'server/tsconfig.json' }],
            },
            setupFiles: ['<rootDir>/server/jest.setup.js'],
        },
        {
            displayName: 'client',
            preset: 'ts-jest',
            testEnvironment: 'jsdom',
            roots: ['<rootDir>/client'],
            testMatch: ['**/*.test.ts?(x)'],
            transform: {
                '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'client/tsconfig.jest.json' }],
            },
            setupFilesAfterEnv: ['@testing-library/jest-dom'],
            moduleNameMapper: {
                '\\.(css|less|sass|scss)$': '<rootDir>/client/__mocks__/styleMock.ts',
                '\\.(png|jpe?g|gif|webp|avif|svg)$': '<rootDir>/client/__mocks__/fileMock.ts',
                '^frimousse$': '<rootDir>/client/__mocks__/emojiPickerMock.tsx',
                '^lottie-react$': '<rootDir>/client/__mocks__/lottieMock.tsx',
            },
        },
    ],
};
