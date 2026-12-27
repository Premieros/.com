// NVIDIA free trial terms prohibit sending confidential or personal information.
// These names are for encrypted storage only. They are NOT in the runtime registry.
export const nvidiaPrototypeModels=['nvidia/nemotron-3-ultra-550b-a55b','nvidia/nemotron-3.5-decision-8b'] as const;
export function isNvidiaPrototypeModel(value:string):boolean{
  return nvidiaPrototypeModels.some(model=>model===value);
}
