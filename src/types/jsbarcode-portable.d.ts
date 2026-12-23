declare module 'jsbarcode' {
  export default function JsBarcode(
    element: SVGSVGElement | HTMLCanvasElement,
    value: string,
    options: { format: string; displayValue: boolean; margin: number; width: number; height: number; fontSize?: number },
  ): void;
}
