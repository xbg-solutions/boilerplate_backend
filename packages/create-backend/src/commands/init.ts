/**
 * Init Command
 * Scaffolds a new XBG backend project
 */

import * as path from 'path';
import * as fs from 'fs-extra';
import * as nativeFs from 'fs';
import inquirer from 'inquirer';
import chalk from 'chalk';
import { execSync } from 'child_process';
import { getOptionalUtilities, getRequiredUtilities } from '../utils-registry';

interface InitOptions {
  directory: string;
  name?: string;
  skipInstall?: boolean;
  config?: string;
}

interface SetupConfig {
  projectName: string;
  firebaseProject: string;
  deploymentMode: 'standalone' | 'monorepo';
  environment: 'development' | 'staging' | 'production';
  multiDB: boolean;
  apiBasePath: string;
  corsOrigins: string;
  features: {
    auth: boolean;
    multiTenant: boolean;
    fileUploads: boolean;
    notifications: boolean;
    analytics: boolean;
    realtime: boolean;
  };
  selectedUtils: string[];
}

const SETUP_CONFIG_DEFAULTS: Omit<SetupConfig, 'projectName' | 'firebaseProject'> = {
  deploymentMode: 'standalone',
  environment: 'development',
  multiDB: true,
  apiBasePath: '/api/v1',
  corsOrigins: 'http://localhost:5173,http://localhost:3000',
  features: {
    auth: true,
    multiTenant: false,
    fileUploads: true,
    notifications: true,
    analytics: false,
    realtime: true,
  },
  selectedUtils: [
    '@xbg.solutions/utils-cache-connector',
    '@xbg.solutions/utils-token-handler',
    '@xbg.solutions/utils-validation',
  ],
};

function loadSetupConfig(configPath: string, fallbackName: string): { answers: any; features: any; selectedUtils: string[] } {
  const resolved = path.resolve(configPath);
  if (!nativeFs.existsSync(resolved)) {
    throw new Error(`Config file not found: ${resolved}`);
  }

  const raw = JSON.parse(nativeFs.readFileSync(resolved, 'utf-8')) as Partial<SetupConfig>;

  if (!raw.firebaseProject) {
    throw new Error('setup-config.json requires "firebaseProject"');
  }

  const merged: SetupConfig = {
    projectName: raw.projectName || fallbackName,
    firebaseProject: raw.firebaseProject,
    deploymentMode: raw.deploymentMode ?? SETUP_CONFIG_DEFAULTS.deploymentMode,
    environment: raw.environment ?? SETUP_CONFIG_DEFAULTS.environment,
    multiDB: raw.multiDB ?? SETUP_CONFIG_DEFAULTS.multiDB,
    apiBasePath: raw.apiBasePath ?? SETUP_CONFIG_DEFAULTS.apiBasePath,
    corsOrigins: raw.corsOrigins ?? SETUP_CONFIG_DEFAULTS.corsOrigins,
    features: { ...SETUP_CONFIG_DEFAULTS.features, ...raw.features },
    selectedUtils: raw.selectedUtils ?? SETUP_CONFIG_DEFAULTS.selectedUtils,
  };

  const answers = {
    projectName: merged.projectName,
    firebaseProject: merged.firebaseProject,
    deploymentMode: merged.deploymentMode,
    environment: merged.environment,
    multiDB: merged.multiDB,
    apiBasePath: merged.apiBasePath,
    corsOrigins: merged.corsOrigins,
  };

  return { answers, features: merged.features, selectedUtils: merged.selectedUtils };
}

/**
 * Safely copy directory recursively using ONLY native fs synchronous operations
 * fs-extra's async operations silently fail on mounted filesystems
 * Uses statSync instead of withFileTypes because Dirent methods are broken on mounted filesystems
 */
function safeCopyDir(src: string, dest: string, filter?: (src: string) => boolean): void {
  console.log(chalk.dim(`  [DEBUG] safeCopyDir: src=${src}, dest=${dest}`));

  // Use native fs.mkdirSync instead of fs-extra's ensureDir
  if (!nativeFs.existsSync(dest)) {
    nativeFs.mkdirSync(dest, { recursive: true });
  }

  // Use plain readdirSync (returns string names) - withFileTypes Dirent is broken on mounted filesystems
  const names = nativeFs.readdirSync(src);
  console.log(chalk.dim(`  [DEBUG] readdir result for ${src}: ${names.length} entries:`, names.join(', ')));

  for (const name of names) {
    const srcPath = path.join(src, name);
    const destPath = path.join(dest, name);

    // Apply filter if provided
    if (filter && !filter(srcPath)) {
      console.log(chalk.dim(`  [DEBUG] filtered out: ${srcPath}`));
      continue;
    }

    // Use statSync to determine file vs directory (Dirent.isDirectory/isFile are broken on mounted fs)
    const stat = nativeFs.statSync(srcPath);
    console.log(chalk.dim(`  [DEBUG] stat for ${srcPath}: isDirectory=${stat.isDirectory()}, isFile=${stat.isFile()}`));

    if (stat.isDirectory()) {
      console.log(chalk.dim(`  [DEBUG] recursing into directory: ${srcPath}`));
      safeCopyDir(srcPath, destPath, filter);
    } else {
      // Use native fs.copyFileSync - reliable on mounted filesystems
      console.log(chalk.dim(`  [DEBUG] copyFileSync: ${srcPath} -> ${destPath}`));
      nativeFs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Safely copy a single file using native fs.copyFileSync
 * fs-extra's async operations silently fail on mounted filesystems
 */
function safeCopyFile(src: string, dest: string): void {
  nativeFs.copyFileSync(src, dest);
}

export async function initProject(options: InitOptions): Promise<void> {
  printBanner();

  const targetDir = path.resolve(options.directory);
  const templateDir = path.resolve(__dirname, '../../src/project-template');
  console.log(chalk.yellow(`[DEBUG] __dirname: ${__dirname}`));
  console.log(chalk.yellow(`[DEBUG] templateDir: ${templateDir}`));

  let answers: any;
  let features: any;
  let selectedUtils: string[];

  if (options.config) {
    // ── Non-interactive: load from config file ───────────
    const fallbackName = options.name || path.basename(targetDir) || 'my-backend-api';
    const config = loadSetupConfig(options.config, fallbackName);
    answers = config.answers;
    features = config.features;
    selectedUtils = config.selectedUtils;
    console.log(chalk.cyan(`Loaded configuration from ${options.config}`));
  } else {
    // ── Interactive: gather configuration ─────────────────
    answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'projectName',
        message: 'Project name:',
        default: options.name || path.basename(targetDir) || 'my-backend-api',
      },
      {
        type: 'input',
        name: 'firebaseProject',
        message: 'Firebase project ID:',
        validate: (input: string) => input.trim() ? true : 'Firebase project ID is required',
      },
      {
        type: 'list',
        name: 'deploymentMode',
        message: 'Deployment mode:',
        choices: [
          { name: 'Backend-only (standalone Firebase Functions)', value: 'standalone' },
          { name: 'Mono-repo (frontend + backend in one repo)', value: 'monorepo' },
        ],
      },
      {
        type: 'list',
        name: 'environment',
        message: 'Initial environment:',
        choices: ['development', 'staging', 'production'],
        default: 'development',
      },
      {
        type: 'confirm',
        name: 'multiDB',
        message: 'Use multi-database mode? (recommended)',
        default: true,
      },
      {
        type: 'input',
        name: 'apiBasePath',
        message: 'API base path:',
        default: '/api/v1',
      },
      {
        type: 'input',
        name: 'corsOrigins',
        message: 'CORS origins:',
        default: 'http://localhost:5173,http://localhost:3000',
      },
    ]);

    // ── Feature flags ─────────────────────────────────────
    features = await inquirer.prompt([
      { type: 'confirm', name: 'auth', message: 'Authentication:', default: true },
      { type: 'confirm', name: 'multiTenant', message: 'Multi-tenant:', default: false },
      { type: 'confirm', name: 'fileUploads', message: 'File uploads:', default: true },
      { type: 'confirm', name: 'notifications', message: 'Notifications:', default: true },
      { type: 'confirm', name: 'analytics', message: 'Analytics:', default: false },
      { type: 'confirm', name: 'realtime', message: 'Realtime (SSE/WebSocket):', default: true },
    ]);

    // ── Utility selection ─────────────────────────────────
    console.log(chalk.cyan('\n── Select Utilities ─────────────────────────────'));
    console.log(chalk.dim('Core utilities (logger, events, errors, firestore) are always included.\n'));

    const optionalUtils = getOptionalUtilities();
    const categories = [...new Set(optionalUtils.map((u) => u.category))];

    const utilChoices = categories.flatMap((category) => {
      const categoryUtils = optionalUtils.filter((u) => u.category === category);
      return [
        new inquirer.Separator(`── ${category.toUpperCase()} ──`),
        ...categoryUtils.map((u) => ({
          name: `${u.name} - ${chalk.dim(u.description)}`,
          value: u.package,
          checked: ['@xbg.solutions/utils-cache-connector', '@xbg.solutions/utils-token-handler', '@xbg.solutions/utils-validation'].includes(u.package),
        })),
      ];
    });

    ({ selectedUtils } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'selectedUtils',
        message: 'Select utilities to include:',
        choices: utilChoices,
        pageSize: 25,
      },
    ]));
  }

  // ── Scaffold project ──────────────────────────────────
  console.log(chalk.cyan('\n── Scaffolding Project ─────────────────────────'));

  // Copy template files
  const functionsDir = path.join(targetDir, 'functions');
  await fs.ensureDir(functionsDir);

  // Copy project structure with error handling
  try {
    const srcTemplatePath = path.join(templateDir, 'functions', 'src');
    const srcTargetPath = path.join(functionsDir, 'src');

    console.log(chalk.yellow(`[DEBUG] About to copy functions/src:`));
    console.log(chalk.yellow(`[DEBUG]   srcTemplatePath: ${srcTemplatePath}`));
    console.log(chalk.yellow(`[DEBUG]   srcTargetPath: ${srcTargetPath}`));

    // Verify source exists before copying
    if (!(await fs.pathExists(srcTemplatePath))) {
      throw new Error(`Template source directory not found at: ${srcTemplatePath}`);
    }

    // Use safeCopyDir to avoid fs.copy issues on mounted/network filesystems
    // No filter needed - the template doesn't contain node_modules
    safeCopyDir(srcTemplatePath, srcTargetPath);

    // Verify the copy succeeded
    if (!(await fs.pathExists(srcTargetPath))) {
      throw new Error(`Failed to create target directory at: ${srcTargetPath}`);
    }

    console.log(chalk.green('  Created'), 'functions/src/');
  } catch (error) {
    console.error(chalk.red('  Failed to copy functions/src/'), error);
    throw error;
  }

  try {
    safeCopyFile(path.join(templateDir, 'functions', 'tsconfig.json'), path.join(functionsDir, 'tsconfig.json'));
    console.log(chalk.green('  Created'), 'functions/tsconfig.json');
  } catch (error) {
    console.error(chalk.red('  Failed to copy tsconfig.json'), error);
    throw error;
  }

  try {
    safeCopyFile(path.join(templateDir, 'functions', 'jest.config.js'), path.join(functionsDir, 'jest.config.js'));
    console.log(chalk.green('  Created'), 'functions/jest.config.js');
  } catch (error) {
    console.error(chalk.red('  Failed to copy jest.config.js'), error);
    throw error;
  }

  // Copy scripts and examples
  try {
    safeCopyDir(path.join(templateDir, '__scripts__'), path.join(targetDir, '__scripts__'));
    console.log(chalk.green('  Created'), '__scripts__/');
  } catch (error) {
    console.error(chalk.red('  Failed to copy __scripts__/'), error);
    throw error;
  }

  try {
    safeCopyDir(path.join(templateDir, '__examples__'), path.join(targetDir, '__examples__'));
    console.log(chalk.green('  Created'), '__examples__/');
  } catch (error) {
    console.error(chalk.red('  Failed to copy __examples__/'), error);
    throw error;
  }

  // Copy .claude directory for AI assistance
  const claudeDir = path.join(templateDir, '.claude');
  if (await fs.pathExists(claudeDir)) {
    try {
      // Never scaffold a local permission allowlist — settings.local.json can
      // auto-approve destructive commands (npm publish, git checkout, rm).
      safeCopyDir(
        claudeDir,
        path.join(targetDir, '.claude'),
        (src) => path.basename(src) !== 'settings.local.json'
      );
      console.log(chalk.green('  Created'), '.claude/');
    } catch (error) {
      console.error(chalk.red('  Failed to copy .claude/'), error);
      throw error;
    }
  }

  // Generate firebase.json
  const firebaseJson = {
    firestore: { rules: 'firestore.rules', indexes: 'firestore.indexes.json' },
    functions: {
      source: 'functions',
      runtime: 'nodejs22',
      ignore: ['node_modules', '.git', 'firebase-debug.log', 'firebase-debug.*.log', '.env.*'],
      predeploy: ['npm --prefix "$RESOURCE_DIR" run build'],
    },
    emulators: {
      functions: { port: 5001 },
      firestore: { port: 8080 },
      ui: { enabled: true, port: 4000 },
      singleProjectMode: true,
    },
  };
  await fs.writeJson(path.join(targetDir, 'firebase.json'), firebaseJson, { spaces: 2 });
  console.log(chalk.green('  Created'), 'firebase.json');

  // Generate .firebaserc
  await fs.writeJson(path.join(targetDir, '.firebaserc'), {
    projects: { default: answers.firebaseProject },
  }, { spaces: 2 });
  console.log(chalk.green('  Created'), '.firebaserc');

  // Copy firestore.rules if exists
  const rulesTemplate = path.join(templateDir, 'firestore.rules');
  if (await fs.pathExists(rulesTemplate)) {
    safeCopyFile(rulesTemplate, path.join(targetDir, 'firestore.rules'));
    console.log(chalk.green('  Created'), 'firestore.rules');
  }

  // Copy firestore.indexes.json if exists (required by the token-revocation query)
  const indexesTemplate = path.join(templateDir, 'firestore.indexes.json');
  if (await fs.pathExists(indexesTemplate)) {
    safeCopyFile(indexesTemplate, path.join(targetDir, 'firestore.indexes.json'));
    console.log(chalk.green('  Created'), 'firestore.indexes.json');
  }

  // Copy UPGRADING.md (dependency-upgrade playbook) if exists
  const upgradingTemplate = path.join(templateDir, 'UPGRADING.md');
  if (await fs.pathExists(upgradingTemplate)) {
    safeCopyFile(upgradingTemplate, path.join(targetDir, 'UPGRADING.md'));
    console.log(chalk.green('  Created'), 'UPGRADING.md');
  }

  // Generate package.json for functions/
  const requiredUtils = getRequiredUtilities();
  const allPackages = [
    '@xbg.solutions/backend-core',
    ...requiredUtils.map((u) => u.package),
    ...(selectedUtils as string[]),
  ];

  const functionsPackageJson = generateFunctionsPackageJson(answers.projectName, allPackages);
  await fs.writeJson(path.join(functionsDir, 'package.json'), functionsPackageJson, { spaces: 2 });
  console.log(chalk.green('  Created'), 'functions/package.json');

  // Write .gitignore files BEFORE the secret-bearing .env so a scaffolded
  // project can never accidentally commit credentials on first push.
  await fs.writeFile(path.join(targetDir, '.gitignore'), rootGitignore());
  await fs.writeFile(path.join(functionsDir, '.gitignore'), functionsGitignore());
  console.log(chalk.green('  Created'), '.gitignore, functions/.gitignore');

  // Generate .env
  const envContent = generateEnvFile(answers, features);
  await fs.writeFile(path.join(functionsDir, '.env'), envContent);
  console.log(chalk.green('  Created'), 'functions/.env');

  // Update tsconfig to remove path aliases (now using packages)
  const tsconfig = await fs.readJson(path.join(functionsDir, 'tsconfig.json'));
  delete tsconfig.compilerOptions.paths;
  await fs.writeJson(path.join(functionsDir, 'tsconfig.json'), tsconfig, { spaces: 2 });

  // ── Install dependencies ──────────────────────────────
  if (!options.skipInstall) {
    let shouldInstall = true;

    if (!options.config) {
      const { install } = await inquirer.prompt([
        { type: 'confirm', name: 'install', message: 'Install dependencies?', default: true },
      ]);
      shouldInstall = install;
    }

    if (shouldInstall) {
      console.log(chalk.dim('\nInstalling dependencies...'));
      try {
        execSync('npm install', { cwd: functionsDir, stdio: 'inherit' });
        console.log(chalk.green('Dependencies installed.'));
      } catch {
        console.error(chalk.red('Failed to install. Run npm install in functions/ manually.'));
      }
    }
  }

  // ── Summary ───────────────────────────────────────────
  printSummary(answers, features, selectedUtils as string[], targetDir);
}

function printBanner(): void {
  console.log(chalk.bold.blue(`
╔════════════════════════════════════════════════════════════╗
║                                                            ║
║   XBG Backend - Project Setup                              ║
║                                                            ║
╚════════════════════════════════════════════════════════════╝
`));
}

function generateFunctionsPackageJson(projectName: string, packages: string[]): Record<string, any> {
  const deps: Record<string, string> = {};

  // Add XBG packages
  for (const pkg of packages) {
    deps[pkg] = '^3.0.0';
  }

  // Add required non-XBG dependencies
  deps['dotenv'] = '^16.3.1';
  deps['firebase-admin'] = '^14.2.0';
  deps['firebase-functions'] = '^7.2.2';

  return {
    name: `${projectName}-functions`,
    version: '1.0.0',
    description: `Backend functions for ${projectName}`,
    main: 'lib/index.js',
    engines: { node: '22' },
    scripts: {
      build: 'tsc',
      'build:watch': 'tsc --watch',
      serve: 'npm run build && firebase emulators:start --only functions',
      shell: 'npm run build && firebase functions:shell',
      start: 'npm run shell',
      deploy: 'firebase deploy --only functions',
      logs: 'firebase functions:log',
      test: 'jest',
      'test:watch': 'jest --watch',
      'test:coverage': 'jest --coverage',
      generate: 'node ../__scripts__/generate.js',
      setup: 'node ../__scripts__/setup.js',
      'deploy:full': 'node ../__scripts__/deploy.js',
      validate: 'node ../__scripts__/validate.js',
      'validate:quick': 'node ../__scripts__/validate.js --skip-tests --skip-build',
    },
    dependencies: deps,
    devDependencies: {
      '@types/node': '^20.11.0',
      'firebase-functions-test': '^3.1.1',
      jest: '^29.7.0',
      'ts-jest': '^29.1.1',
      typescript: '^5.3.3',
    },
    private: true,
  };
}

function rootGitignore(): string {
  return `# Dependencies
node_modules/

# Environment variables (ignore every .env* except the checked-in example)
.env
.env.*
!.env.example

# Compiled output. Anchored: a bare \`lib/\` also hides functions/src/lib.
/functions/lib/
dist/
build/
*.tsbuildinfo

# Firebase
.firebase/
firebase-debug.log
firebase-debug.*.log
.runtimeconfig.json

# Service account keys / credentials
serviceAccountKey*.json
*-credentials.json

# Logs
*.log
npm-debug.log*

# OS / IDE
.DS_Store
Thumbs.db
.vscode/
.idea/
*.swp
`;
}

function functionsGitignore(): string {
  return `# Compiled JavaScript. Anchored: a bare \`lib/\` also hides src/lib.
/lib/
src/**/*.js
src/**/*.js.map
*.tsbuildinfo

# Dependencies
node_modules/

# Environment variables (ignore every .env* except the checked-in example)
.env
.env.*
!.env.example

# Service account keys / credentials
serviceAccountKey*.json
*-credentials.json

# Generated code (keep the folder marker, ignore instances)
src/generated/*
!src/generated/.gitkeep

# Testing
coverage/

# Logs
*.log
`;
}

function generateEnvFile(answers: any, features: any): string {
  return `# ──────────────────────────────────────────────────────────
# Application
# ──────────────────────────────────────────────────────────
APP_NAME=${answers.projectName}
APP_VERSION=1.0.0
NODE_ENV=${answers.environment}
PORT=5001

# ──────────────────────────────────────────────────────────
# Firebase
# ──────────────────────────────────────────────────────────
FIREBASE_PROJECT_ID=${answers.firebaseProject}

# ──────────────────────────────────────────────────────────
# Database
# ──────────────────────────────────────────────────────────
MAIN_DATABASE_ID=${answers.multiDB ? 'main' : '(default)'}
ANALYTICS_DATABASE_ID=${answers.multiDB ? 'analytics' : '(default)'}

# ──────────────────────────────────────────────────────────
# API
# ──────────────────────────────────────────────────────────
API_BASE_PATH=${answers.apiBasePath}
CORS_ORIGINS=${answers.corsOrigins}
REQUEST_SIZE_LIMIT=10mb

# ──────────────────────────────────────────────────────────
# Features
# ──────────────────────────────────────────────────────────
FEATURE_AUTHENTICATION=${features.auth}
FEATURE_MULTI_TENANT=${features.multiTenant}
FEATURE_FILE_UPLOADS=${features.fileUploads}
FEATURE_NOTIFICATIONS=${features.notifications}
FEATURE_ANALYTICS=${features.analytics}
FEATURE_REALTIME=${features.realtime}

# ──────────────────────────────────────────────────────────
# Rate Limiting
# ──────────────────────────────────────────────────────────
RATE_LIMIT_ENABLED=true
RATE_LIMIT_WINDOW_MS=900000
RATE_LIMIT_MAX=100

# ──────────────────────────────────────────────────────────
# Logging
# ──────────────────────────────────────────────────────────
LOG_LEVEL=info

# ──────────────────────────────────────────────────────────
# PII Encryption (generate with: openssl rand -hex 32)
# ──────────────────────────────────────────────────────────
PII_ENCRYPTION_KEY=

# ──────────────────────────────────────────────────────────
# JWT / Authentication
# ──────────────────────────────────────────────────────────
JWT_ISSUER=${answers.projectName}
JWT_AUDIENCE=${answers.projectName}-api
JWT_EXPIRES_IN=1h
JWT_REFRESH_EXPIRES_IN=7d
TOKEN_BLACKLIST_ENABLED=true
`;
}

function printSummary(answers: any, features: any, selectedUtils: string[], _targetDir: string): void {
  const enabledFeatures = Object.entries(features)
    .filter(([, v]) => v)
    .map(([k]) => k);

  console.log(chalk.green.bold('\nProject created successfully!'));
  console.log(`
${chalk.bold('Configuration:')}
  Project:          ${answers.projectName}
  Firebase project: ${answers.firebaseProject}
  Mode:             ${answers.deploymentMode}
  Database:         ${answers.multiDB ? 'Multi-DB' : 'Single'}
  Features:         ${enabledFeatures.join(', ') || 'None'}
  Utilities:        ${selectedUtils.length} selected

${chalk.bold('Next steps:')}
  1. Review functions/.env and add integration keys as needed
  2. Define your data model in __examples__/
  3. Run ${chalk.cyan('npm run generate __examples__/your-model.ts')} to generate code
  4. Register generated controllers in functions/src/index.ts
  5. Run ${chalk.cyan('npm run build')} to compile
  6. Run ${chalk.cyan('npm start')} for local development

${chalk.bold('Update propagation:')}
  Run ${chalk.cyan('npx @xbg.solutions/create-backend sync')} to check for and apply updates
  Run ${chalk.cyan('npm update')} in functions/ to update @xbg packages
`);
}
