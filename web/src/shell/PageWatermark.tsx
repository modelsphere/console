import { useEffect, useRef } from "react";

export function PageWatermark({ text, username, opacity, dark }: { text: string; username: string; opacity: number; dark: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layer = ref.current;
    if (!layer) return;
    function draw() {
      const lines = (text.trim() || `${username} · ${new Date().toLocaleDateString()}`).split("\n");
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx || !layer) return;
      ctx.font = "15px sans-serif";
      const width = Math.min(650, Math.max(240, ...lines.map(line => ctx.measureText(line).width + 48)));
      const height = Math.max(140, Math.min(lines.length, 8) * 20 + 80);
      canvas.width = width * 2;
      canvas.height = height * 2;
      ctx.scale(2, 2);
      ctx.translate(width / 2, height / 2);
      ctx.rotate(-Math.PI / 9);
      ctx.textAlign = "center";
      ctx.font = "15px sans-serif";
      ctx.fillStyle = dark ? "white" : "black";
      lines.slice(0, 8).forEach((line, i, shown) => ctx.fillText(line, 0, (i - (shown.length - 1) / 2) * 20, width - 32));
      layer.style.backgroundImage = `url("${canvas.toDataURL()}")`;
      layer.style.backgroundSize = `${width}px ${height}px`;
    }
    draw();
    if (!text.trim()) {
      const timer = setInterval(draw, 60000);
      return () => clearInterval(timer);
    }
  }, [text, username, dark]);
  return <div ref={ref} data-slot="watermark" aria-hidden="true" className="pointer-events-none fixed inset-0 z-40" style={{ opacity: opacity / 100 }} />;
}
