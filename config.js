// Backend settings (Supabase). Both values are PUBLIC by design: the publishable key
// is safe in the browser because row level security protects the data.
// Never put the secret / service_role key in this repo.
// Leave both empty to run in local-only mode (accounts stay in this browser).
window.QRL_CONFIG = {
  supabaseUrl: 'https://cnqfedrpacbuxvxjcxbn.supabase.co',
  supabaseAnonKey: 'sb_publishable_t_I8Is-2RbNy0B0nf_tXGg_ISoKNbZj'
};
