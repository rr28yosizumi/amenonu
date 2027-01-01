fn main() {
    // Non-framework macOS interpreters may advertise an empty prefix.
    if pyo3_build_config::get()
        .python_framework_prefix
        .as_deref()
        .is_some_and(|p| !p.is_empty())
    {
        pyo3_build_config::add_python_framework_link_args();
    }
}
