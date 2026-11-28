// Names typosquatters imitate: widely installed npm and PyPI packages, and
// the MCP and agent tooling an Atomic person is most likely to add. A
// dependency one edit away from one of these (and not itself on the list)
// is reported as a typosquat. Names shorter than five characters are never
// compared: at that length one edit reaches too many real packages.

export const POPULAR_NPM: ReadonlySet<string> = new Set([
  "react", "react-dom", "react-router", "react-router-dom", "redux", "react-redux", "next", "vue", "vue-router", "nuxt",
  "svelte", "angular", "@angular/core", "preact", "solid-js", "express", "koa", "fastify", "hapi", "nestjs",
  "@nestjs/core", "lodash", "lodash-es", "underscore", "ramda", "moment", "dayjs", "date-fns", "luxon", "axios",
  "node-fetch", "cross-fetch", "isomorphic-fetch", "got", "request", "superagent", "undici", "ws", "socket.io",
  "socket.io-client", "chalk", "colors", "kleur", "picocolors", "debug", "commander", "yargs", "minimist",
  "inquirer", "prompts", "ora", "boxen", "figlet", "dotenv", "cross-env", "cross-spawn", "execa", "shelljs",
  "rimraf", "mkdirp", "glob", "fast-glob", "globby", "chokidar", "fs-extra", "graceful-fs", "uuid", "nanoid",
  "classnames", "clsx", "tailwindcss", "postcss", "autoprefixer", "sass", "less", "styled-components",
  "@emotion/react", "typescript", "ts-node", "tsx", "esbuild", "webpack", "webpack-cli", "rollup", "vite",
  "parcel", "babel-core", "@babel/core", "@babel/preset-env", "eslint", "prettier", "jest", "mocha", "chai",
  "vitest", "sinon", "supertest", "cypress", "playwright", "puppeteer", "selenium-webdriver", "jsdom", "cheerio",
  "mongoose", "mongodb", "sequelize", "typeorm", "prisma", "@prisma/client", "knex", "pg", "mysql", "mysql2",
  "sqlite3", "better-sqlite3", "redis", "ioredis", "bcrypt", "bcryptjs", "jsonwebtoken", "passport", "helmet",
  "cors", "body-parser", "cookie-parser", "multer", "morgan", "winston", "pino", "bunyan", "nodemon", "pm2",
  "concurrently", "husky", "lint-staged", "semver", "yaml", "js-yaml", "xml2js", "fast-xml-parser", "ajv",
  "joi", "yup", "zod", "validator", "qs", "query-string", "form-data", "mime", "mime-types", "sharp", "jimp",
  "canvas", "electron", "electron-builder", "firebase", "firebase-admin", "aws-sdk", "@aws-sdk/client-s3",
  "stripe", "openai", "@anthropic-ai/sdk", "@anthropic-ai/claude-code", "@openai/codex", "@google/gemini-cli",
  "@google/genai", "@google/generative-ai", "langchain", "@langchain/core", "ai", "@modelcontextprotocol/sdk",
  "@modelcontextprotocol/server-filesystem", "@modelcontextprotocol/server-github", "@modelcontextprotocol/server-memory",
  "@modelcontextprotocol/server-everything", "@modelcontextprotocol/inspector", "@playwright/mcp", "mcp-remote",
  "discord.js", "telegraf", "twilio", "nodemailer", "ethers", "web3", "bignumber.js", "big.js", "decimal.js",
  "rxjs", "immer", "zustand", "mobx", "jquery", "bootstrap", "three", "d3", "chart.js", "highlight.js",
  "marked", "markdown-it", "remark", "rehype", "unified", "handlebars", "ejs", "pug", "mustache", "nunjucks",
  "graphql", "apollo-server", "@apollo/client", "graphql-request", "npm", "yarn", "pnpm", "node-gyp",
  "node-sass", "coffee-script", "event-stream", "flatmap-stream", "ua-parser-js", "coa", "rc", "eslint-scope",
  "left-pad", "is-number", "is-promise", "core-js", "tslib", "regenerator-runtime", "source-map",
  "source-map-support", "string-width", "strip-ansi", "ansi-regex", "ansi-styles", "supports-color",
  "wrap-ansi", "escape-string-regexp", "through2", "readable-stream", "safe-buffer", "inherits", "once",
  "async", "bluebird", "q", "tar", "archiver", "adm-zip", "unzipper", "jszip", "open", "keytar", "serialport",
  "puppeteer-core", "chrome-launcher", "lighthouse", "zx", "esno", "ts-jest", "babel-jest", "vue-loader",
]);

export const POPULAR_PYPI: ReadonlySet<string> = new Set([
  "requests", "urllib3", "httpx", "aiohttp", "certifi", "idna", "charset-normalizer", "numpy", "pandas", "scipy",
  "matplotlib", "seaborn", "plotly", "scikit-learn", "tensorflow", "keras", "torch", "torchvision", "transformers",
  "datasets", "tokenizers", "accelerate", "diffusers", "huggingface-hub", "sentencepiece", "openai", "anthropic",
  "langchain", "langchain-core", "langchain-community", "llama-index", "tiktoken", "google-generativeai",
  "google-genai", "mcp", "fastmcp", "pydantic", "pydantic-core", "fastapi", "starlette", "uvicorn", "gunicorn",
  "flask", "django", "djangorestframework", "celery", "redis", "sqlalchemy", "alembic", "psycopg2",
  "psycopg2-binary", "psycopg", "pymysql", "mysqlclient", "pymongo", "boto3", "botocore", "s3transfer",
  "awscli", "google-cloud-storage", "azure-storage-blob", "cryptography", "pycryptodome", "pyopenssl",
  "paramiko", "bcrypt", "pyjwt", "python-jose", "passlib", "python-dotenv", "pyyaml", "toml", "tomli",
  "jinja2", "markupsafe", "click", "typer", "rich", "colorama", "tqdm", "setuptools", "wheel", "pip",
  "virtualenv", "poetry", "pipenv", "pytest", "pytest-cov", "coverage", "tox", "nose", "mock", "black",
  "flake8", "pylint", "mypy", "isort", "ruff", "pre-commit", "beautifulsoup4", "lxml", "html5lib",
  "selenium", "playwright", "scrapy", "pillow", "opencv-python", "imageio", "python-dateutil", "pytz",
  "arrow", "pendulum", "six", "attrs", "packaging", "typing-extensions", "protobuf", "grpcio", "websockets",
  "websocket-client", "pyserial", "psutil", "docker", "kubernetes", "ansible", "fabric", "invoke",
  "discord-py", "python-telegram-bot", "slack-sdk", "twilio", "stripe", "web3", "jupyter", "notebook",
  "ipython", "ipykernel", "streamlit", "gradio", "dash", "networkx", "sympy", "statsmodels", "xgboost",
  "lightgbm", "catboost", "nltk", "spacy", "gensim", "openpyxl", "xlrd", "pyarrow", "polars", "duckdb",
]);

/** Real packages that happen to sit one edit from a popular name. */
export const KNOWN_DISTINCT: ReadonlySet<string> = new Set([
  "prompt", "dotenvx", "color", "colour", "chalk-template", "execa-cli", "globals", "mocha-junit", "nodemon-webpack",
  "request-promise", "requests-oauthlib", "requests-toolbelt", "pytest-mock", "pytest-asyncio", "boto", "attr",
  "tslint", "eclint", "safer-buffer", "coffeescript", "jsdoc", "semiver", "preact", "reacts", "chokidar-cli", "yarnpkg",
]);
