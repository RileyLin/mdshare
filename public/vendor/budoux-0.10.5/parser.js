/**
 * @license
 * Copyright 2021 Google LLC
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { htmlSpec } from './data/html_spec.js';
const INVISIBLE_FORMAT_CHARS = new Set(htmlSpec.invisible_format_chars);
const COMBINING_MARK = /^\p{M}$/u;
const ZWJ = '\u200d';
// Characters outside General_Category M that UAX #29 still keeps in the cluster
// before them: ZWNJ (Extend), Thai and Lao SARA AM (SpacingMark) and the
// halfwidth katakana voiced sound marks (Extend).
const EXTEND_NOT_MARK = new Set([0x200c, 0x0e33, 0x0eb3, 0xff9e, 0xff9f]);
const isRegionalIndicator = (cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
/**
 * Checks whether chars[i] continues the grapheme cluster before it.
 *
 * A boundary before such a character would split a combining mark (such as a
 * decomposed dakuten U+3099), a variation selector, an emoji modifier or tag,
 * a ZWJ sequence, a regional indicator pair or CR LF.
 *
 * @param chars The visible characters (code points) of a sentence.
 * @param offsets The UTF-16 offset of each character in the sentence.
 * @param i An index into chars, greater than 0.
 * @return True if no boundary may be placed before chars[i].
 */
const continuesCluster = (chars, offsets, i) => {
    var _a, _b;
    // An invisible format character in between already ends the cluster.
    if (offsets[i - 1] + chars[i - 1].length !== offsets[i])
        return false;
    const ch = chars[i];
    if (ch === ZWJ || chars[i - 1] === ZWJ)
        return true;
    const cp = (_a = ch.codePointAt(0)) !== null && _a !== void 0 ? _a : 0;
    if (isRegionalIndicator(cp)) {
        // Only the second regional indicator of an adjacent pair continues it.
        let j = i - 1;
        while (j >= 0 &&
            isRegionalIndicator((_b = chars[j].codePointAt(0)) !== null && _b !== void 0 ? _b : 0) &&
            offsets[j] + chars[j].length === offsets[j + 1]) {
            j--;
        }
        return (i - j) % 2 === 0;
    }
    // Below U+0300 only LF continues a cluster, after CR.
    if (cp < 0x300)
        return ch === '\n' && chars[i - 1] === '\r';
    // No combining mark lies among U+4E00-9FFF ideographs.
    if (cp >= 0x4e00 && cp <= 0x9fff)
        return false;
    if ((cp >= 0x1f3fb && cp <= 0x1f3ff) ||
        (cp >= 0xe0020 && cp <= 0xe007f) ||
        EXTEND_NOT_MARK.has(cp)) {
        return true;
    }
    return COMBINING_MARK.test(ch);
};
/**
 * Base BudouX parser.
 */
export class Parser {
    /**
     * Constructs a BudouX parser.
     * @param model A model data.
     */
    constructor(model) {
        this.model = new Map(Object.entries(model).map(([k, v]) => [
            k,
            new Map(Object.entries(v)),
        ]));
        this.totalScore = [...this.model.values()]
            .flatMap((group) => [...group.values()])
            .reduce((prev, curr) => prev + curr, 0);
    }
    /**
     * Parses the input sentence and returns a list of semantic chunks.
     *
     * @param sentence An input sentence.
     * @return The retrieved chunks.
     */
    parse(sentence) {
        if (sentence === '')
            return [];
        const boundaries = this.parseBoundaries(sentence);
        const result = [];
        let start = 0;
        for (const boundary of boundaries) {
            result.push(sentence.slice(start, boundary));
            start = boundary;
        }
        result.push(sentence.slice(start));
        return result;
    }
    /**
     * Parses the input sentence and returns a list of boundaries.
     *
     * Invisible format characters (such as U+200B ZERO WIDTH SPACE) are treated
     * as transparent in the feature window so repeated segmentation stays
     * idempotent. No boundary is placed inside a grapheme cluster, such as
     * before a combining mark or a variation selector.
     *
     * @param sentence An input sentence.
     * @return The list of UTF-16 code unit offsets of the boundaries.
     */
    parseBoundaries(sentence) {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o;
        const result = [];
        if (sentence === '')
            return result;
        const uw1 = this.model.get('UW1');
        const uw2 = this.model.get('UW2');
        const uw3 = this.model.get('UW3');
        const uw4 = this.model.get('UW4');
        const uw5 = this.model.get('UW5');
        const uw6 = this.model.get('UW6');
        const bw1 = this.model.get('BW1');
        const bw2 = this.model.get('BW2');
        const bw3 = this.model.get('BW3');
        const tw1 = this.model.get('TW1');
        const tw2 = this.model.get('TW2');
        const tw3 = this.model.get('TW3');
        const tw4 = this.model.get('TW4');
        const chars = [];
        const offsets = [];
        let utf16Offset = 0;
        for (const ch of sentence) {
            if (INVISIBLE_FORMAT_CHARS.has(ch)) {
                utf16Offset += ch.length;
                continue;
            }
            chars.push(ch);
            offsets.push(utf16Offset);
            utf16Offset += ch.length;
        }
        for (let i = 1; i < chars.length; i++) {
            let score = -this.totalScore;
            // NOTE: Score values in models may be negative.
            if (i > 2) {
                score += 2 * ((_a = uw1 === null || uw1 === void 0 ? void 0 : uw1.get(chars[i - 3])) !== null && _a !== void 0 ? _a : 0);
                score +=
                    2 * ((_b = tw1 === null || tw1 === void 0 ? void 0 : tw1.get(chars[i - 3] + chars[i - 2] + chars[i - 1])) !== null && _b !== void 0 ? _b : 0);
            }
            if (i > 1) {
                score += 2 * ((_c = uw2 === null || uw2 === void 0 ? void 0 : uw2.get(chars[i - 2])) !== null && _c !== void 0 ? _c : 0);
                score += 2 * ((_d = bw1 === null || bw1 === void 0 ? void 0 : bw1.get(chars[i - 2] + chars[i - 1])) !== null && _d !== void 0 ? _d : 0);
                score += 2 * ((_e = tw2 === null || tw2 === void 0 ? void 0 : tw2.get(chars[i - 2] + chars[i - 1] + chars[i])) !== null && _e !== void 0 ? _e : 0);
            }
            score += 2 * ((_f = uw3 === null || uw3 === void 0 ? void 0 : uw3.get(chars[i - 1])) !== null && _f !== void 0 ? _f : 0);
            score += 2 * ((_g = uw4 === null || uw4 === void 0 ? void 0 : uw4.get(chars[i])) !== null && _g !== void 0 ? _g : 0);
            score += 2 * ((_h = bw2 === null || bw2 === void 0 ? void 0 : bw2.get(chars[i - 1] + chars[i])) !== null && _h !== void 0 ? _h : 0);
            if (i + 1 < chars.length) {
                score += 2 * ((_j = uw5 === null || uw5 === void 0 ? void 0 : uw5.get(chars[i + 1])) !== null && _j !== void 0 ? _j : 0);
                score += 2 * ((_k = bw3 === null || bw3 === void 0 ? void 0 : bw3.get(chars[i] + chars[i + 1])) !== null && _k !== void 0 ? _k : 0);
                score += 2 * ((_l = tw3 === null || tw3 === void 0 ? void 0 : tw3.get(chars[i - 1] + chars[i] + chars[i + 1])) !== null && _l !== void 0 ? _l : 0);
            }
            if (i + 2 < chars.length) {
                score += 2 * ((_m = uw6 === null || uw6 === void 0 ? void 0 : uw6.get(chars[i + 2])) !== null && _m !== void 0 ? _m : 0);
                score += 2 * ((_o = tw4 === null || tw4 === void 0 ? void 0 : tw4.get(chars[i] + chars[i + 1] + chars[i + 2])) !== null && _o !== void 0 ? _o : 0);
            }
            if (score > 0 && !continuesCluster(chars, offsets, i))
                result.push(offsets[i]);
        }
        return result;
    }
}
//# sourceMappingURL=parser.js.map