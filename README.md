# Ride computer

A cycling computer that runs in a phone browser. Plain files, no build step.

- `engine.js`: distance, speed, calorie and route maths (tests in `tests`, run `node --test`)
- `maps.js`: the OpenStreetMap and Google maps
- `app.js`: buttons, GPS, saving, summary
- `sw.js`: lets the app open without a signal

It must be served over https, or phones will not share GPS. Add `?demo=1` to the address for a simulated ride.

## Using Google Maps
1. In Google Cloud, create a project with billing on.
2. Enable **Maps JavaScript API** and **Routes API**.
3. Create an API key. Restrict it to those two APIs and to your app's web address.
4. In the app: More > Google Maps API key.
