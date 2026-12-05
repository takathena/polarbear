"use client";
// /admin — route terpisah yang merender shell yang sama (DR-13: satu aplikasi, /admin dijaga role)
import { useEffect } from "react";
import { useStore } from "@/lib/store";
import Page from "../page";

export default function AdminPage() {
  const setView = useStore((s) => s.setView);
  useEffect(() => { setView("admin"); }, [setView]);
  return <Page />;
}
