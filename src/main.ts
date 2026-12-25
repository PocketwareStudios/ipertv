import { mount } from 'svelte-appkit';
import App from './App.svelte';
import { app } from './lib/app.svelte.ts';
import './selftest.ts'; // defines __runSelfTest, which the host calls only with --self-test

mount(App);
void app.start();
