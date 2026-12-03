declare module "plotly.js-dist-min" {
  type PlotlyStatic = {
    react: (
      el: HTMLElement,
      data: unknown[],
      layout?: unknown,
      config?: unknown
    ) => Promise<unknown> | void;
    purge: (el: HTMLElement) => void;
    Plots: { resize: (el: HTMLElement) => void };
  };
  const Plotly: PlotlyStatic;
  export = Plotly;
}
