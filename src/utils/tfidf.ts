
/**
 * Lightweight TF-IDF engine for fast, dependency-free semantic ranking of memory engrams.
 *
 * Design goals:
 *  - Microsecond-scale scoring (no async, no external deps, no tokenizer training).
 *  - Corpus-relative weighting: a rare token like "prisma" outranks a ubiquitous one like "file".
 *  - Deterministic + transparent (inspectable scores) so callers can log and debug ranking.
 */

export interface TfIdfDocument {
    /** Stable identifier of the document (used in the resulting score map). */
    id: string;
    /** Weighted text fields used to build the term-frequency vector. */
    title?: string;
    tags?: string[];
    content?: string;
}

export interface TfIdfQueryHit {
    id: string;
    score: number;
}

const STOP_WORDS = new Set<string>([
    'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was', 'one',
    'our', 'out', 'has', 'have', 'his', 'how', 'its', 'may', 'new', 'now', 'old', 'see', 'two', 'who',
    'did', 'get', 'let', 'put', 'say', 'she', 'too', 'use', 'with', 'that', 'this', 'from', 'they',
    'will', 'would', 'there', 'their', 'what', 'about', 'which', 'when', 'make', 'like', 'time',
    'just', 'know', 'take', 'into', 'your', 'some', 'could', 'them', 'than', 'then', 'only', 'come',
    'its', 'over', 'also', 'back', 'after', 'work', 'first', 'well', 'even', 'want', 'because',
    'these', 'give', 'most', 'should', 'must', 'need', 'does', 'doing', 'done', 'been', 'being',
    'were', 'where', 'while', 'such', 'each', 'more', 'other', 'very', 'much', 'here', 'still', 'used'
]);

/**
 * Tokenizes text into lowercase terms. Splits on non-alphanumerics, keeps tokens >= 2 chars,
 * drops stop-words, and performs light suffix stemming (plural + common verb endings).
 */
export function tokenize(text: string): string[] {
    if (!text) return [];
    const raw = text.toLowerCase().replace(/[^a-z0-9\s_]+/g, ' ').split(/\s+/);
    const out: string[] = [];
    for (const w of raw) {
        if (w.length < 2) continue;
        if (STOP_WORDS.has(w)) continue;
        out.push(stem(w));
    }
    return out;
}

/** Minimal, conservative stemmer (plural / -ing / -ed) — avoids external dependencies. */
export function stem(word: string): string {
    if (word.length <= 3) return word;
    if (word.endsWith('ies')) return word.slice(0, -3) + 'y';
    if (word.endsWith('ses') || word.endsWith('xes') || word.endsWith('zes')) return word.slice(0, -2);
    if (word.endsWith('ing')) return word.slice(0, -3);
    if (word.endsWith('ed')) return word.slice(0, -2);
    if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    return word;
}

/** Extracts hashtags (#like_this) as lowercase tags. */
export function extractHashtags(text: string): string[] {
    const tags: string[] = [];
    const re = /#([\w-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text || '')) !== null) {
        tags.push(m[1].toLowerCase());
    }
    return Array.from(new Set(tags));
}

/** Builds a weighted term-frequency vector for one document. */
function buildTermFrequency(doc: TfIdfDocument): Map<string, number> {
    const tf = new Map<string, number>();
    const add = (terms: string[], weight: number) => {
        for (const t of terms) {
            tf.set(t, (tf.get(t) || 0) + weight);
        }
    };
    add(tokenize(doc.title || ''), 3);       // title terms weigh most
    add((doc.tags || []).flatMap(t => tokenize(t)), 2);
    add(tokenize(doc.content || ''), 1);
    return tf;
}

/**
 * TF-IDF corpus ranking: computes IDF over the corpus and L2-normalizes term vectors
 * so scores are comparable across documents of different length.
 */
export class TfIdfIndex {
    private df: Map<string, number> = new Map();
    private docs: TfIdfDocument[] = [];
    private vectors: Map<string, Map<string, number>> = new Map();
    private docCount = 0;

    constructor(documents: TfIdfDocument[]) {
        this.docs = documents;
        this.docCount = documents.length;
        for (const d of documents) {
            const tf = buildTermFrequency(d);
            const seen = new Set(tf.keys());
            for (const term of seen) {
                this.df.set(term, (this.df.get(term) || 0) + 1);
            }
        }
        for (const d of documents) {
            const tf = buildTermFrequency(d);
            const vec = new Map<string, number>();
            let norm = 0;
            for (const [term, freq] of tf.entries()) {
                const idf = this.idf(term);
                const w = (1 + Math.log(freq)) * idf;
                vec.set(term, w);
                norm += w * w;
            }
            const len = Math.sqrt(norm) || 1;
            for (const [term, w] of vec.entries()) {
                vec.set(term, w / len);
            }
            this.vectors.set(d.id, vec);
        }
    }

    private idf(term: string): number {
        const df = this.df.get(term) || 0;
        return Math.log(1 + (this.docCount + 1) / (df + 1)) + 1;
    }

    /**
     * Scores every document against the query, returning only positive hits sorted by score desc.
     * @param query raw query string (hashtags are extracted and boosted).
     * @param opts  optional boost weights + cap.
     */
    public search(query: string, opts?: { hashtagBoost?: number; limit?: number }): TfIdfQueryHit[] {
        const hashtagBoost = opts?.hashtagBoost ?? 25;
        const limit = opts?.limit ?? 20;
        const queryHashtags = extractHashtags(query);
        const queryTerms = tokenize(query.replace(/#[\w-]+/g, ' '));
        if (queryTerms.length === 0 && queryHashtags.length === 0) return [];

        // L2-normalize the query vector
        const qVec = new Map<string, number>();
        let qNorm = 0;
        for (const t of queryTerms) {
            const idf = this.idf(t);
            qVec.set(t, (qVec.get(t) || 0) + idf);
        }
        for (const [t, w] of qVec.entries()) qNorm += w * w;
        const qLen = Math.sqrt(qNorm) || 1;

        const hits: TfIdfQueryHit[] = [];
        for (const doc of this.docs) {
            const vec = this.vectors.get(doc.id);
            if (!vec) continue;
            let score = 0;
            for (const [term, qw] of qVec.entries()) {
                const dw = vec.get(term);
                if (dw) score += (qw / qLen) * dw;
            }
            // Hashtag boost: exact tag match adds a flat bonus
            if (queryHashtags.length > 0 && doc.tags && doc.tags.length > 0) {
                const docTags = new Set(doc.tags.map(t => t.toLowerCase()));
                for (const qt of queryHashtags) {
                    if (docTags.has(qt)) score += hashtagBoost / (limit + 1);
                }
            }
            if (score > 0) hits.push({ id: doc.id, score });
        }
        hits.sort((a, b) => b.score - a.score);
        return hits.slice(0, limit);
    }
}

/** Convenience helper: rank documents by TF-IDF relevance to a query. */
export function rankByTfIdf(documents: TfIdfDocument[], query: string, opts?: { hashtagBoost?: number; limit?: number }): TfIdfQueryHit[] {
    if (documents.length === 0) return [];
    return new TfIdfIndex(documents).search(query, opts);
}
