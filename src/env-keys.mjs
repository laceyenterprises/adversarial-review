export function envKeys(env) {
  // Object.keys on Node's native env queries each key through getenv.
  // Read the names directly and take a fresh list on every call.
  return env === process.env ? Object.getOwnPropertyNames(env) : Object.keys(env);
}
