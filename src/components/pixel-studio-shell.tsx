"use client";

import dynamic from "next/dynamic";

const PixelStudio = dynamic(() => import("@/components/pixel-studio"), {
  ssr: false,
  loading: () => (
    <main className="min-h-screen px-4 py-4 text-[#1c1f23] sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-4">
        <header className="flex flex-col justify-between gap-3 border-b border-[#cfd7df] pb-4 lg:flex-row lg:items-end">
          <div>
            <p className="text-xs font-semibold uppercase text-[#0f8b8d]">Pixel Room</p>
            <h1 className="mt-1 text-3xl font-black leading-tight sm:text-4xl">
              共同ピクセルスタジオ
            </h1>
          </div>
          <span className="inline-flex w-fit items-center gap-2 rounded-md border border-[#cfd7df] bg-white px-3 py-2 text-sm font-semibold">
            <span className="h-2.5 w-2.5 rounded-full bg-[#68717c]" />
            読み込み中
          </span>
        </header>
        <section className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)_240px]">
          <aside className="min-h-64 border border-[#cfd7df] bg-white" />
          <section className="flex min-h-[480px] items-center justify-center border border-[#cfd7df] bg-white p-4">
            <div className="aspect-square w-full max-w-[min(76vh,760px)] border border-[#1c1f23] bg-[#eef2f6]" />
          </section>
          <aside className="min-h-64 border border-[#cfd7df] bg-white" />
        </section>
      </div>
    </main>
  ),
});

export default function PixelStudioShell() {
  return <PixelStudio />;
}
