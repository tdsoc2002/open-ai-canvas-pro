export interface BrowserCompatibility {
    readonly belowBaseline: boolean;
    readonly missingFeatures: readonly string[];
}

function detectBrowserCompatibility(): BrowserCompatibility {
    if (typeof window === "undefined") {
        return { belowBaseline: false, missingFeatures: [] };
    }
    const missingFeatures: string[] = [];
    const arrayProto = Array.prototype as unknown as Record<string, unknown>;
    if (typeof arrayProto.toSorted !== "function") {
        missingFeatures.push("Array.prototype.toSorted");
    }
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && !CSS.supports("color", "color-mix(in srgb, red, blue)")) {
        missingFeatures.push("CSS color-mix()");
    }
    return {
        belowBaseline: missingFeatures.length > 0,
        missingFeatures,
    };
}

// 必须在安装 polyfill 前检测，才能准确识别原生能力低于基线的旧浏览器。
export const browserCompatibility: BrowserCompatibility = detectBrowserCompatibility();

export function isLikelyBrowserCompatError(error: unknown): boolean {
    if (browserCompatibility.belowBaseline) return true;
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    return /\b(?:toSorted|toReversed|toSpliced|findLast|findLastIndex|groupBy|withResolvers)\b.+is not a function/i.test(message);
}

function defineMethod(target: object, key: string, value: unknown) {
    if (key in target) return;
    Object.defineProperty(target, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
    });
}

function installBrowserPolyfills() {
    defineMethod(Array.prototype, "toSorted", function toSorted<T>(this: T[], compareFn?: (a: T, b: T) => number): T[] {
        return Array.from(this).sort(compareFn);
    });

    defineMethod(Array.prototype, "toReversed", function toReversed<T>(this: T[]): T[] {
        return Array.from(this).reverse();
    });

    defineMethod(Array.prototype, "toSpliced", function toSpliced<T>(this: T[], start: number, deleteCount?: number, ...items: T[]): T[] {
        const copy = Array.from(this);
        if (arguments.length <= 1) {
            copy.splice(start);
        } else {
            copy.splice(start, deleteCount ?? 0, ...items);
        }
        return copy;
    });

    defineMethod(Array.prototype, "findLast", function findLast<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown): T | undefined {
        for (let index = this.length - 1; index >= 0; index -= 1) {
            const value = this[index];
            if (predicate.call(thisArg, value, index, this)) return value;
        }
        return undefined;
    });

    defineMethod(Array.prototype, "findLastIndex", function findLastIndex<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown): number {
        for (let index = this.length - 1; index >= 0; index -= 1) {
            if (predicate.call(thisArg, this[index], index, this)) return index;
        }
        return -1;
    });

    defineMethod(Map, "groupBy", function groupBy<K, T>(items: Iterable<T>, keySelector: (item: T, index: number) => K): Map<K, T[]> {
        const result = new Map<K, T[]>();
        let index = 0;
        for (const item of items) {
            const key = keySelector(item, index);
            index += 1;
            const bucket = result.get(key);
            if (bucket) {
                bucket.push(item);
            } else {
                result.set(key, [item]);
            }
        }
        return result;
    });

    defineMethod(Object, "groupBy", function groupBy<K extends PropertyKey, T>(items: Iterable<T>, keySelector: (item: T, index: number) => K): Partial<Record<K, T[]>> {
        const result = Object.create(null) as Partial<Record<K, T[]>>;
        let index = 0;
        for (const item of items) {
            const key = keySelector(item, index);
            index += 1;
            const bucket = result[key];
            if (bucket) {
                bucket.push(item);
            } else {
                result[key] = [item];
            }
        }
        return result;
    });
}

installBrowserPolyfills();
