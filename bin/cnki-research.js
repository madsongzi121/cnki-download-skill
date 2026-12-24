#!/usr/bin/env node
"use strict";

const { runCli } = require("../src/cli");
const { EXIT_CODES } = require("../src/config");

runCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = Number.isInteger(code) ? code : EXIT_CODES.OK;
  })
  .catch((error) => {
    const code = error && Number.isInteger(error.exitCode) ? error.exitCode : EXIT_CODES.ERROR;
    console.error(`[cnki-research] ${error && error.message ? error.message : String(error)}`);
    process.exitCode = code;
  });
