/** Loaded with `node --import` so that a real server process works without the internet. */
import { fakeFetch } from './exchange.ts';

globalThis.fetch = fakeFetch as typeof fetch;
