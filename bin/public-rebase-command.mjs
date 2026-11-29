#!/usr/bin/env node
import { isPublicHygieneRepo } from '../src/public-hygiene.mjs';
import { resetPublicRebaseAuthor } from '../src/public-git-identity.mjs';

const repo = process.argv[2];
if (!repo) throw new Error('Missing repository from Trusted Job Metadata');
if (isPublicHygieneRepo(repo)) process.stdout.write(resetPublicRebaseAuthor);
