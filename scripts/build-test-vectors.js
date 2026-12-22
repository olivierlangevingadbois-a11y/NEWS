#!/usr/bin/env node
// Recalcule tests/fixtures/meaning/ : les vecteurs de sens des articles de test,
// pour que les tests tournent partout sans le modèle. À relancer après avoir
// modifié les articles de test ou src/pipeline/meaning.js (demande npm run model).
import { fileURLToPath } from 'node:url';
import { embedArticles, writeCache } from '../src/pipeline/meaning.js';
import { demoArticles, mixupArticles, VECTORS } from '../tests/helpers.js';

const modelDir = fileURLToPath(new URL('../models', import.meta.url));
const { cache } = await embedArticles([...demoArticles(), ...mixupArticles()], { modelDir });
writeCache(VECTORS, cache);
console.log(`${cache.size} vecteurs écrits dans ${VECTORS}`);
