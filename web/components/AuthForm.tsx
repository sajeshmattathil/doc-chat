"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";

export default function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isSignup = mode === "signup";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api(`/auth/${mode}`, { method: "POST", json: { email, password } });
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <main className="min-h-full grid place-items-center bg-panel px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8">
          <div className="text-2xl font-semibold tracking-tight">DocChat</div>
          <p className="mt-1 text-muted">Ask your own documents. Every answer shows where it came from.</p>
        </div>
        <form onSubmit={submit} className="rounded-xl border border-line bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{isSignup ? "Create your account" : "Sign in"}</h1>
          <label className="mt-5 block text-sm font-medium" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2.5 text-base"
          />
          <label className="mt-4 block text-sm font-medium" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete={isSignup ? "new-password" : "current-password"}
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2.5 text-base"
          />
          {isSignup && <p className="mt-1 text-xs text-muted">At least 8 characters.</p>}
          {error && (
            <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-bad">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="mt-6 w-full rounded-lg bg-brand px-4 py-2.5 font-medium text-white disabled:opacity-60"
          >
            {busy ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
          </button>
          <p className="mt-4 text-center text-sm text-muted">
            {isSignup ? "Already have an account? " : "New here? "}
            <Link className="font-medium text-brand" href={isSignup ? "/login" : "/signup"}>
              {isSignup ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </form>
        <p className="mt-4 text-xs text-muted">
          Your documents are visible only to you. Deleting a document removes the file and everything taken from it.
        </p>
      </div>
    </main>
  );
}
