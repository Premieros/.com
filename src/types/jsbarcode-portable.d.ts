declare module 'jsbarcode' {
  export default function JsBarcode(
    element: SVGSVGElement,
    value: string,
    options: { format: 'CODE128'; displayValue: boolean; margin: number; width: number; height: number },
  ): SVGSVGElement;
}
