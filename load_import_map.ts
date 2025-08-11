import { fromFileUrl, isAbsolute, join, toFileUrl } from "@std/path";
import { ensure } from "@core/unknownutil";
import type { ImportMap } from "./import_map.ts";
import { isImportMap } from "./import_map.ts";

/**
 * A function that loads an import map from a given path.
 *
 * @param path - The absolute path to the import map file
 * @returns The validated import map object (can be a Promise or a value)
 * @throws When the import map cannot be loaded or is invalid
 */
export type ImportMapLoader = (
  path: string,
) => PromiseLike<ImportMap> | ImportMap;

/**
 * Options for {@linkcode loadImportMap}.
 */
export interface LoadImportMapOptions {
  /**
   * Optional custom loader function for loading the import map.
   *
   * The loader must validate the loaded data and ensure it conforms to
   * the {@linkcode ImportMap} schema before returning it.
   * If not provided, uses the default loader.
   *
   * @example
   * ```typescript ignore
   * const options: LoadImportMapOptions = {
   *   loader: async (path) => {
   *     // Custom loading and parse logic
   *     const content = await customFetch(path);
   *     const rawData = customParse(content);
   *
   *     // Validate before returning
   *     return ensure(rawData, isImportMap);
   *   }
   * };
   * ```
   */
  loader?: ImportMapLoader;
}

/**
 * Loads an import map from a JSON file and resolves relative paths.
 *
 * This function reads an import map JSON file and resolves all relative paths
 * in the imports and scopes sections relative to the import map file's location.
 * This ensures that relative paths work correctly regardless of where the
 * import map is loaded from.
 *
 * @param path - Path to the import map JSON file (can be relative, absolute or URL)
 * @param options - Optional loading options
 * @returns A promise that resolves to the loaded and normalized ImportMap
 * @throws When the loading fails or the import map is invalid
 *
 * @example
 * ```typescript ignore
 * // Load from a relative path
 * const importMap = await loadImportMap("./config/import_map.json");
 *
 * // Load from an absolute path
 * const importMap2 = await loadImportMap("/path/to/import_map.json");
 *
 * // Load from a remote URL
 * const importMap3 = await loadImportMap("https://example.com/import_map.json");
 *
 * // Load with a custom loader
 * const importMap4 = await loadImportMap("./config/import_map.json", {
 *   loader: customLoaderFunction,
 * });
 * ```
 *
 * @example
 * If your import_map.json contains:
 * ```json
 * {
 *   "imports": {
 *     "@utils/": "./src/utils/",
 *     "lodash": "https://cdn.skypack.dev/lodash"
 *   }
 * }
 * ```
 *
 * And is located at `/project/config/import_map.json`, the resolved result will be:
 * ```json
 * {
 *   "imports": {
 *     "@utils/": "file:///project/config/src/utils/",
 *     "lodash": "https://cdn.skypack.dev/lodash"
 *   }
 * }
 * ```
 */
export async function loadImportMap(
  path: string,
  options: LoadImportMapOptions = {},
): Promise<ImportMap> {
  // Resolve the path to absolute if it's relative
  // Otherwise (URL or absolute path), use it as-is
  const absolutePath = isUrl(path) || isAbsolute(path)
    ? path
    : join(Deno.cwd(), path);

  // Load the import map
  let importMap: ImportMap;
  if (options.loader) {
    // Use the custom loader if provided
    importMap = await options.loader(absolutePath);
  } else if (!isUrl(path) || path.startsWith("file:")) {
    // Use the file system loader, if not a URL or file URL
    importMap = await fsImportMapLoader(absolutePath);
  } else {
    // Use the remote loader, otherwise
    importMap = await remoteImportMapLoader(path);
  }

  // Get the base url of the import map
  const importMapUrl = isUrl(absolutePath)
    ? absolutePath
    : toFileUrl(absolutePath).href;
  const baseUrl = new URL(".", importMapUrl);

  // Resolve relative paths in imports
  const resolvedImports: Record<string, string> = {};
  for (const [key, value] of Object.entries(importMap.imports)) {
    resolvedImports[key] = resolveImportPath(value, baseUrl);
  }

  // Resolve relative paths in scopes if they exist
  let resolvedScopes: Record<string, Record<string, string>> | undefined;
  if (importMap.scopes) {
    resolvedScopes = {};
    for (const [scopeKey, scopeImports] of Object.entries(importMap.scopes)) {
      // Resolve the scope key itself if it's relative
      const resolvedScopeKey = resolveImportPath(scopeKey, baseUrl);

      // Resolve the imports within this scope
      const resolvedScopeImports: Record<string, string> = {};
      for (const [importKey, importValue] of Object.entries(scopeImports)) {
        resolvedScopeImports[importKey] = resolveImportPath(
          importValue,
          baseUrl,
        );
      }

      resolvedScopes[resolvedScopeKey] = resolvedScopeImports;
    }
  }

  return {
    imports: resolvedImports,
    ...(resolvedScopes && { scopes: resolvedScopes }),
  };
}

/**
 * File system import map loader.
 *
 * Reads the file from disk, parses the JSON, and validates the structure.
 * This is the built-in loader for local file system.
 *
 * @param path - The absolute path or file: URL to the import map file
 * @returns A promise that resolves to the validated import map object
 */
async function fsImportMapLoader(path: string): Promise<ImportMap> {
  // Convert file URL to path if needed
  const filePath = isUrl(path) ? fromFileUrl(path) : path;

  // Read and parse the import map file
  const content = await Deno.readTextFile(filePath);
  const rawImportMap = JSON.parse(content);

  // Validate the import map structure
  const importMap = ensure(rawImportMap, isImportMap);

  return importMap;
}

/**
 * Remote import map loader.
 *
 * Fetches the import map from a URL, parses the JSON, and validates the structure.
 * This can the built-in loader for remote.
 *
 * @param url - The URL to fetch the import map from
 * @returns A promise that resolves to the validated import map object
 */
async function remoteImportMapLoader(url: string): Promise<ImportMap> {
  // Fetch the import map from the URL
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to load import map from ${url}: ${response.statusText}`,
    );
  }

  // Read and parse the import map body
  const rawImportMap = await response.json();

  // Validate the import map structure
  const importMap = ensure(rawImportMap, isImportMap);

  return importMap;
}

/**
 * Resolves a path in an import map relative to a base directory.
 *
 * @param path - The path to resolve (can be relative, absolute, or a URL)
 * @param baseUrl - The base URL to resolve path
 * @returns The resolved path as a URL string
 */
function resolveImportPath(path: string, baseUrl: URL): string {
  // If it's already a URL (http://, https://, file://), return as-is
  if (isUrl(path)) {
    return path;
  }

  // If it's an absolute (starts with /) or relative path (./ or ../),
  // retuns the resolved URL based on the baseUrl
  if (path.startsWith("/") || path.startsWith("./") || path.startsWith("../")) {
    return new URL(path, baseUrl).href;
  }

  // Otherwise, return as-is (could be a bare specifier or other pattern)
  return path;
}

/**
 * Checks if a string is a valid URL.
 */
function isUrl(str: string): boolean {
  try {
    new URL(str);
    return true;
  } catch {
    return false;
  }
}
