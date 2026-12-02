#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod network;
mod settings;
mod stage;
mod studio;

fn main() {
    studio::run();
}
