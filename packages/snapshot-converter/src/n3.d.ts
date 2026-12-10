// The part of N3 (https://github.com/rdfjs/N3.js, MIT) this package uses; N3 2.x ships no type declarations.
declare module "n3" {
  export interface Term {
    termType: "NamedNode" | "BlankNode" | "Literal" | "Variable" | "DefaultGraph" | "Quad";
    value: string;
    language?: string;
  }
  export interface Quad {
    subject: Term;
    predicate: Term;
    object: Term;
  }
  export class Parser {
    constructor(options?: { format?: string; baseIRI?: string });
    parse(input: NodeJS.ReadableStream | string, callback: (error: Error | null, quad: Quad | null) => void): void;
  }
}
