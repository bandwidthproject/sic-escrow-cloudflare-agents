declare module "solc" {
  interface SolcCompiler {
    compile(inputJson: string): string;
    version(): string;
  }
  const solc: SolcCompiler;
  export default solc;
}
