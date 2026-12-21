
const mysql = require("mysql2/promise");

const pool = mysql.createPool({
    host: "127.0.0.1",
    port: 3306,
    user: "hokas_sf749c_brickpopcorn",
    password: process.env.DB_PASSWORD,
    database: "hokas_sf749c_brickpopcorn",
    ssl: {
        rejectUnauthorized: false
    }
});

async function initializeDatabase() {
    const [rows] = await pool.query("SELECT NOW()");

    console.log("🍿 Connected to Brick Popcorn MySQL!");
    console.log("Database time:", rows[0]["NOW()"]);
}

module.exports = {
    pool,
    initializeDatabase
};
