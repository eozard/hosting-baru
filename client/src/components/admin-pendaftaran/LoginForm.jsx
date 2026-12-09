import { Lock, User, Key, Loader2, AlertCircle, UserCog } from "lucide-react";

const LoginForm = ({
  username,
  setUsername,
  password,
  setPassword,
  loading,
  error,
  onSubmit,
  onBack,
  showSeedButton,
  seeding,
  onSeedAdmin,
}) => {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[#113e5b] via-[#103a56] to-[#0c324a] p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-xl overflow-hidden">
          <div className="bg-gradient-to-r from-teal-400 to-emerald-400 px-6 py-4 text-center text-[#113e5b]">
            <div className="inline-flex items-center justify-center w-12 h-12 bg-white/30 rounded-full mb-2">
              <Lock className="w-6 h-6 text-[#113e5b]" />
            </div>
            <h1 className="text-xl font-bold text-[#113e5b]">Admin Pendaftaran</h1>
          </div>

          <div className="p-6">
            {error && (
              <div className="mb-4 flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-lg">
                <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}

            <form onSubmit={onSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Username
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <User className="w-4 h-4 text-gray-400" />
                  </div>
                  <input
                    type="text"
                    className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-400 focus:border-teal-400"
                    placeholder="Masukkan username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={loading}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <Key className="w-4 h-4 text-gray-400" />
                  </div>
                  <input
                    type="password"
                    className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-400 focus:border-teal-400"
                    placeholder="Masukkan password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                  />
                </div>
              </div>

              <button
                type="submit"
                className={`w-full py-2.5 rounded-lg font-semibold text-[#113e5b] transition-all flex items-center justify-center gap-2 ${
                  loading || !username.trim() || !password.trim()
                    ? "bg-gray-400 cursor-not-allowed"
                    : "bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300"
                }`}
                disabled={loading || !username.trim() || !password.trim()}
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    Login
                  </>
                )}
              </button>
            </form>

            <div className="mt-4 text-center">
              <button
                onClick={onBack}
                className="text-sm text-teal-700 hover:text-teal-800"
              >
                ← Kembali ke Halaman Utama
              </button>
            </div>

            {showSeedButton && (
              <div className="mt-4 pt-4 border-t">
                <div className="bg-teal-50 border border-teal-200 rounded-lg p-3 mb-3">
                  <p className="text-sm text-teal-800">
                    Belum ada akun admin. Klik tombol di bawah untuk membuat admin default.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onSeedAdmin}
                  disabled={seeding}
                  className="w-full py-2 px-4 bg-white border-2 border-teal-500 text-teal-700 hover:bg-teal-50 rounded-lg font-medium transition-all flex items-center justify-center gap-2"
                >
                  {seeding ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <UserCog className="w-4 h-4" />
                      Setup Admin Default
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default LoginForm;
