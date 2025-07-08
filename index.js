// Import Express
const express = require('express');
const cors = require("cors");
const dotenv = require("dotenv");

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

const app = express();

app.use(cors());
app.use(express.json());

// Server port
const port = process.env.PORT || 3000;

// Root route
app.get('/', (req, res) => {
  res.send(`
    <html>
      <head>
        <title>My Express App</title>
      </head>
      <body>
        <h1>Hello from Express!</h1>
        <p>This is a simple one-page Express.js app.</p>
      </body>
    </html>
  `);
});

// Start server
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
