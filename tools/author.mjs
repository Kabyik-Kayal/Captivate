#!/usr/bin/env node
// npm run author -- <script-path> [--name <show>]
import { main } from './author-lib.mjs';

process.exitCode = await main(process.argv.slice(2));
