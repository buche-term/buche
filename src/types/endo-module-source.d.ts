// What we use of @endo/module-source (its own types are TypeScript sources that need Babel's
// types: not worth checking).
export class ModuleSource {
    constructor(source: string, location?: string);
    readonly imports: string[];
    readonly exports: string[];
    readonly reexports: string[];
    readonly __syncModuleProgram__: string;
}
