macro_rules! blocking_task {
    ($task:ident, $request:ty, $run:path, $output:ty) => {
        pub struct $task {
            request: $request,
        }

        impl Task for $task {
            type Output = $output;
            type JsValue = $output;

            fn compute(&mut self) -> Result<Self::Output> {
                let cancel = $crate::token_of(self.request.cancel);
                $run(&self.request, &cancel)
            }

            fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
                Ok(output)
            }
        }
    };
}
