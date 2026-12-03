#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod avatar;
mod network;
mod profiles;
mod providers;
mod settings;
mod stage;
mod startup;
mod studio;

fn main() {
    studio::run();
}
